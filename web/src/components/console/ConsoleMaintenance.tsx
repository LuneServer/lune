import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  DatabaseBackup,
  Download,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Save,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  formatBytes,
  type BackupList,
  type MaintenanceConfig,
  type MaintenanceStatus,
  type MaintenanceRunReport,
  type MaintenanceTask,
} from '../../lib/api';
import { Switch } from '../Switch';
import { PANEL, PanelHeader, StatusDot, TONAL_PILL } from './ui';

const TASK_LABELS: Record<MaintenanceTask, string> = {
  artwork: 'Orphaned artwork',
  transcode_cache: 'Transcode and subtitle cache',
  audit: 'Audit log pruning',
  chapter_thumbnails: 'Chapter stills',
  trickplay: 'Scrubbing previews',
  optimize_db: 'SQLite Optimization',
  ratings: 'External ratings',
  backup: 'Database backup',
};

function taskLabel(task: string): string {
  return task in TASK_LABELS ? TASK_LABELS[task as MaintenanceTask] : task;
}

/** Skipped tasks reported by the server, falling back to legacy busy flags for older servers. */
function skippedTasks(run: MaintenanceRunReport): { task: string; reason: string }[] {
  if (run.skipped) return run.skipped;
  const out: { task: string; reason: string }[] = [];
  if (run.skipped_artwork_scan_busy) out.push({ task: 'artwork', reason: 'Library scan in progress' });
  if (run.skipped_chapters_busy) out.push({ task: 'chapter_thumbnails', reason: 'Scan or playback in progress' });
  if (run.skipped_trickplay_busy) out.push({ task: 'trickplay', reason: 'Scan or playback in progress' });
  return out;
}

/** One-line result for a manual run, never claiming success for a task that did not run. */
function describeRun(label: string, run: MaintenanceRunReport | undefined): { text: string; warn: boolean } {
  if (!run) return { text: `${label} completed.`, warn: false };
  if (run.canceled || run.outcome === 'canceled') return { text: `${label} canceled.`, warn: true };
  const skipped = skippedTasks(run);
  if (skipped.length === 0 && run.errors?.length) {
    return { text: `${label} finished with errors (${run.errors.join('; ')}).`, warn: true };
  }
  if (skipped.length === 0) return { text: `${label} completed.`, warn: false };
  const reasons = skipped.map((s) => `${taskLabel(s.task)}: ${s.reason}`).join('; ');
  const allSkipped = run.outcome ? run.outcome === 'skipped' : Boolean(run.task);
  return {
    text: allSkipped ? `${label} skipped (${reasons}).` : `${label} finished with skipped tasks (${reasons}).`,
    warn: true,
  };
}

const DEFAULT_CONFIG: MaintenanceConfig = {
  enabled: true,
  interval_hours: 24,
  schedule_time: '03:00',
  cleanup_orphaned_artwork: true,
  artwork_grace_hours: 24,
  cleanup_transcode_cache: true,
  subtitle_cache_days: 30,
  prune_audit_logs: true,
  audit_retention_days: 90,
  optimize_database: true,
  generate_chapter_thumbnails: true,
  generate_trickplay: true,
  trickplay_interval_seconds: 10,
  trickplay_width: 320,
  sync_external_ratings: true,
  backup_database: true,
  backup_retention_count: 7,
};

const TRICKPLAY_INTERVALS = [5, 10, 20, 30];
const TRICKPLAY_WIDTHS: { px: number; label: string }[] = [
  { px: 240, label: 'Compact · 240px' },
  { px: 320, label: 'Standard · 320px' },
  { px: 480, label: 'Sharp · 480px' },
];

const INTERVAL_PRESETS: { label: string; hours: number }[] = [
  { label: '12h', hours: 12 },
  { label: 'Daily', hours: 24 },
  { label: '3 days', hours: 72 },
  { label: 'Weekly', hours: 168 },
];

function formatTimestamp(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function TogglePill(props: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  loading?: boolean;
}) {
  return <Switch {...props} />;
}

interface Props {
  onStagedRestoreChange?: (pending: boolean) => void;
}

export function ConsoleMaintenance({ onStagedRestoreChange }: Props) {
  const statusCardRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<MaintenanceStatus | null>(null);
  const [cfg, setCfg] = useState<MaintenanceConfig>(DEFAULT_CONFIG);
  const [backups, setBackups] = useState<BackupList | null>(null);

  const [intervalInput, setIntervalInput] = useState('24');
  const [useFixedTime, setUseFixedTime] = useState(true);
  const [scheduleTimeInput, setScheduleTimeInput] = useState('03:00');
  const [graceInput, setGraceInput] = useState('24');
  const [subDaysInput, setSubDaysInput] = useState('30');
  const [auditDaysInput, setAuditDaysInput] = useState('90');
  const [backupRetentionInput, setBackupRetentionInput] = useState('7');

  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [runningTask, setRunningTask] = useState<MaintenanceTask | 'all' | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [err, setErr] = useState('');
  const [feedback, setFeedback] = useState('');
  const [feedbackWarn, setFeedbackWarn] = useState(false);

  const [backupBusy, setBackupBusy] = useState(false);
  const [uploadingRestore, setUploadingRestore] = useState(false);
  const [restoreBusyName, setRestoreBusyName] = useState('');
  const [deleteBusyName, setDeleteBusyName] = useState('');
  const [cancelingRestore, setCancelingRestore] = useState(false);
  const [confirmRestoreName, setConfirmRestoreName] = useState<string | null>(null);
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);
  const [backupErr, setBackupErr] = useState('');
  const [backupFeedback, setBackupFeedback] = useState('');

  function syncStagedRestore(list: BackupList | null, st?: MaintenanceStatus | null) {
    const pending = Boolean(
      list?.restart_required || list?.staged_restore || st?.restart_required || st?.staged_restore,
    );
    onStagedRestoreChange?.(pending);
  }

  function hydrate(next: MaintenanceStatus) {
    setStatus(next);
    const c: MaintenanceConfig = { ...DEFAULT_CONFIG, ...(next.config ?? {}) };
    setCfg(c);
    setIntervalInput(String(c.interval_hours));
    if (c.schedule_time && c.schedule_time.trim() !== '') {
      setUseFixedTime(true);
      setScheduleTimeInput(c.schedule_time.trim());
    } else {
      setUseFixedTime(false);
    }
    setGraceInput(String(c.artwork_grace_hours));
    setSubDaysInput(String(c.subtitle_cache_days));
    setAuditDaysInput(String(c.audit_retention_days));
    setBackupRetentionInput(String(c.backup_retention_count ?? 7));
  }

  async function refreshBackups() {
    try {
      const list = await api.adminListBackups();
      setBackups(list);
      syncStagedRestore(list);
    } catch {
      // Non-fatal if backups endpoint unavailable on older servers
    }
  }

  async function loadInitial() {
    setLoading(true);
    setLoadErr('');
    try {
      const [res, list] = await Promise.all([
        api.adminGetMaintenance(),
        api.adminListBackups().catch(() => null),
      ]);
      hydrate(res);
      setBackups(list);
      syncStagedRestore(list, res);
      setLoaded(true);
    } catch (error) {
      setLoadErr(error instanceof ApiError ? error.message : 'Failed to load maintenance settings');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadErr('');
    Promise.all([api.adminGetMaintenance(), api.adminListBackups().catch(() => null)])
      .then(([res, list]) => {
        if (!cancelled) {
          hydrate(res);
          setBackups(list);
          syncStagedRestore(list, res);
          setLoaded(true);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadErr(
            error instanceof ApiError ? error.message : 'Failed to load maintenance settings',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll live status & progress while a manual or scheduled pass is running without overwriting unsaved draft edits.
  useEffect(() => {
    if (!status?.running && !runningNow) return;
    let active = true;
    const poll = () => {
      api
        .adminGetMaintenance()
        .then((res) => {
          if (active) setStatus(res);
        })
        .catch(() => {});
    };
    const timer = window.setInterval(poll, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [status?.running, runningNow]);

  function clearFeedback() {
    if (feedback) setFeedback('');
    if (err) setErr('');
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!loaded) return;
    setErr('');
    setFeedback('');

    const intervalHours = Number.parseInt(intervalInput.trim(), 10);
    if (!Number.isFinite(intervalHours) || intervalHours < 1 || intervalHours > 720) {
      setErr('Schedule interval must be between 1 and 720 hours.');
      return;
    }

    let graceHours = cfg.artwork_grace_hours;
    if (cfg.cleanup_orphaned_artwork) {
      const parsed = Number.parseInt(graceInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 168) {
        setErr('Artwork grace period must be between 1 and 168 hours.');
        return;
      }
      graceHours = parsed;
    }

    let subDays = cfg.subtitle_cache_days;
    if (cfg.cleanup_transcode_cache) {
      const parsed = Number.parseInt(subDaysInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 365) {
        setErr('Extracted subtitle cache retention must be between 1 and 365 days.');
        return;
      }
      subDays = parsed;
    }

    let auditDays = cfg.audit_retention_days;
    if (cfg.prune_audit_logs) {
      const parsed = Number.parseInt(auditDaysInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 7 || parsed > 3650) {
        setErr('Audit log retention must be between 7 and 3650 days.');
        return;
      }
      auditDays = parsed;
    }

    let backupRetention = cfg.backup_retention_count ?? 7;
    if (cfg.backup_database ?? true) {
      const parsed = Number.parseInt(backupRetentionInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 90) {
        setErr('Backup retention count must be between 1 and 90 backups.');
        return;
      }
      backupRetention = parsed;
    }

    const trimmedTime = useFixedTime ? scheduleTimeInput.trim() : '';
    if (useFixedTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmedTime)) {
      setErr('Preferred run time must be in 24-hour HH:MM format (e.g. 03:00).');
      return;
    }

    setSaving(true);
    try {
      const payload: MaintenanceConfig = {
        ...cfg,
        interval_hours: intervalHours,
        schedule_time: trimmedTime,
        artwork_grace_hours: graceHours,
        subtitle_cache_days: subDays,
        audit_retention_days: auditDays,
        backup_database: cfg.backup_database ?? true,
        backup_retention_count: backupRetention,
      };
      const updated = await api.adminSaveMaintenanceConfig(payload);
      hydrate(updated);
      setFeedbackWarn(false);
      setFeedback('Maintenance settings saved and rescheduled live.');
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to save maintenance settings');
    } finally {
      setSaving(false);
    }
  }

  async function handleRunNow(task?: MaintenanceTask) {
    setErr('');
    setFeedback('');
    setRunningNow(true);
    setRunningTask(task ?? 'all');
    setCanceling(false);
    requestAnimationFrame(() => {
      statusCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    try {
      const updated = await api.adminRunMaintenance(task);
      // Preserve any unsaved form draft edits; only refresh live status and last-run report.
      setStatus(updated);
      const label = task ? TASK_LABELS[task] : 'Housekeeping pass';
      const result = describeRun(label, updated.last_run);
      setFeedback(result.text);
      setFeedbackWarn(result.warn);
      if (!task || task === 'backup') {
        void refreshBackups();
      }
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to run maintenance');
    } finally {
      setRunningNow(false);
      setRunningTask(null);
      setCanceling(false);
    }
  }

  async function handleCancelRun() {
    setErr('');
    setCanceling(true);
    try {
      const updated = await api.adminCancelMaintenance();
      setStatus(updated);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to cancel maintenance');
      setCanceling(false);
    }
  }

  async function handleCreateBackup() {
    setBackupErr('');
    setBackupFeedback('');
    setBackupBusy(true);
    try {
      const res = await api.adminCreateBackup();
      setBackups({
        backups: res.backups,
        total_bytes: res.total_bytes,
        staged_restore: res.staged_restore,
        restart_required: res.restart_required,
      });
      syncStagedRestore(res);
      setBackupFeedback(`Backup ${res.backup.name} created (${formatBytes(res.backup.size_bytes)}).`);
    } catch (error) {
      setBackupErr(error instanceof ApiError ? error.message : 'Failed to create database backup');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleUploadRestoreFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupErr('');
    setBackupFeedback('');
    setUploadingRestore(true);
    try {
      const staged = await api.adminUploadRestoreBackup(file);
      await refreshBackups();
      setBackupFeedback(
        `Staged ${staged.source_name} for restore. Restart Lune Server to apply it.`,
      );
    } catch (error) {
      setBackupErr(error instanceof ApiError ? error.message : 'Failed to upload backup file');
    } finally {
      setUploadingRestore(false);
    }
  }

  async function handleStageRestore(name: string) {
    setBackupErr('');
    setBackupFeedback('');
    setRestoreBusyName(name);
    try {
      const staged = await api.adminStageRestoreFromBackup(name);
      setConfirmRestoreName(null);
      await refreshBackups();
      setBackupFeedback(
        `Staged ${staged.source_name} for restore. Restart Lune Server to apply it.`,
      );
    } catch (error) {
      setBackupErr(error instanceof ApiError ? error.message : 'Failed to stage database restore');
    } finally {
      setRestoreBusyName('');
    }
  }

  async function handleCancelStagedRestore() {
    setBackupErr('');
    setBackupFeedback('');
    setCancelingRestore(true);
    try {
      await api.adminCancelStagedRestore();
      await refreshBackups();
      setBackupFeedback('Staged database restore canceled.');
    } catch (error) {
      setBackupErr(error instanceof ApiError ? error.message : 'Failed to cancel staged restore');
    } finally {
      setCancelingRestore(false);
    }
  }

  async function handleDeleteBackup(name: string) {
    setBackupErr('');
    setBackupFeedback('');
    setDeleteBusyName(name);
    try {
      await api.adminDeleteBackup(name);
      setConfirmDeleteName(null);
      await refreshBackups();
      setBackupFeedback(`Deleted ${name}.`);
    } catch (error) {
      setBackupErr(error instanceof ApiError ? error.message : 'Failed to delete backup');
    } finally {
      setDeleteBusyName('');
    }
  }

  if (loading) {
    return (
      <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-8 flex items-center justify-center gap-2 text-sm text-ink-secondary">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading maintenance settings…
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="rounded-xl bg-surface border border-danger/30 p-6 flex flex-col items-center justify-center gap-3 text-center">
        <AlertTriangle className="w-5 h-5 text-danger" />
        <div className="space-y-1">
          <div className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Unable to load maintenance settings</div>
          <p className="text-sm text-danger">{loadErr || 'Please check server connectivity and try again.'}</p>
        </div>
        <button
          type="button"
          onClick={() => void loadInitial()}
          className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent text-sm font-semibold h-11 px-3.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          Retry
        </button>
      </div>
    );
  }

  const lastRun = status?.last_run;
  const stagedRestore = backups?.staged_restore ?? status?.staged_restore;

  return (
    <div className="space-y-6">
      {/* Pending Staged Restore Banner */}
      {stagedRestore && (
        <div className="rounded-xl bg-warning/10 border border-warning/30 p-4 text-sm text-warning flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="font-semibold">
                Database restore staged — restart Lune Server to apply
              </div>
              <p className="text-[13px] leading-relaxed">
                Source <span className="font-mono">{stagedRestore.source_name}</span> (
                {formatBytes(stagedRestore.size_bytes)}) · {stagedRestore.metadata.user_count}{' '}
                {stagedRestore.metadata.user_count === 1 ? 'user' : 'users'},{' '}
                {stagedRestore.metadata.library_count}{' '}
                {stagedRestore.metadata.library_count === 1 ? 'library' : 'libraries'},{' '}
                {stagedRestore.metadata.media_item_count}{' '}
                {stagedRestore.metadata.media_item_count === 1 ? 'item' : 'items'}. Your current
                database will be saved as a pre-restore backup before swapping.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={cancelingRestore}
            onClick={() => void handleCancelStagedRestore()}
            className="inline-flex items-center gap-1.5 rounded-full bg-warning/15 hover:bg-warning/25 border-warning/30 disabled:opacity-50 text-warning text-sm font-semibold h-11 px-4 transition-colors cursor-pointer shrink-0 self-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            {cancelingRestore ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <X className="w-3.5 h-3.5" />
            )}
            Cancel staged restore
          </button>
        </div>
      )}

      {/* Status & Manual Run Card */}
      <div
        ref={statusCardRef}
        className="scroll-mt-20 rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Housekeeping status</h2>
            <p className="text-sm text-ink-secondary mt-0.5">
              Lightweight background maintenance keeps cached artwork, transcode leftovers, audit
              logs, and SQLite tidy without interrupting playback.
            </p>
          </div>

          <button
            type="button"
            disabled={runningNow || status?.running}
            onClick={() => void handleRunNow()}
            className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold h-11 px-3.5 transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            {runningNow || status?.running ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            {runningNow || status?.running ? 'Running…' : 'Run maintenance now'}
          </button>
        </div>

        <dl className="divide-y divide-tone/[0.06] text-sm border-t border-tone/[0.06]">
          {([
            [
              'Schedule',
              status?.config.enabled
                ? status.config.schedule_time
                  ? `Every ${status.config.interval_hours}h at ${status.config.schedule_time}`
                  : `Every ${status.config.interval_hours}h`
                : 'Paused',
            ],
            ['Next run', status?.config.enabled ? formatTimestamp(status.next_run_at) : 'Not scheduled'],
            [
              'Last run',
              lastRun ? `${formatTimestamp(lastRun.finished_at)} · took ${lastRun.duration_ms}ms` : 'Never',
            ],
          ] as [string, string][]).map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-6 py-2.5">
              <dt className="text-ink-secondary">{label}</dt>
              <dd className="text-ink font-medium tabular-nums text-right">{value}</dd>
            </div>
          ))}
        </dl>

        {(status?.running || runningNow) && (
          <div className="rounded-2xl bg-canvas border border-tone/[0.1] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-telemetry shrink-0" />
                <span className="font-medium text-ink truncate">
                  {status?.progress?.label ?? 'Running housekeeping pass…'}
                </span>
                {status?.progress && status.progress.total_steps > 0 && (
                  <span className="text-[13px] text-ink-secondary tabular-nums shrink-0">
                    Step {status.progress.step} of {status.progress.total_steps}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <span className="text-base font-semibold text-ink tabular-nums">
                  {status?.progress ? `${status.progress.percent}%` : '…'}
                </span>
                <button
                  type="button"
                  disabled={canceling}
                  onClick={handleCancelRun}
                  className="inline-flex items-center gap-1 rounded-full bg-danger/15 hover:bg-danger/25 border-danger/30 disabled:opacity-50 text-danger text-sm font-semibold px-4 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  {canceling ? 'Canceling…' : 'Cancel'}
                </button>
              </div>
            </div>
            <div className="h-1.5 w-full rounded-full bg-tone/[0.08] overflow-hidden">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
                style={{ width: `${Math.max(4, status?.progress?.percent ?? 5)}%` }}
              />
            </div>
            {status?.progress?.detail && (
              <div className="text-[13px] text-ink-secondary truncate tabular-nums">
                {status.progress.detail}
              </div>
            )}
          </div>
        )}

        {lastRun && (
          <div className="rounded-2xl bg-canvas border border-tone/[0.06] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ink-secondary">
              <span className="font-medium text-ink">
                Last Pass Summary ({lastRun.trigger === 'manual'
                  ? 'Manual'
                  : lastRun.trigger === 'resume'
                    ? 'Resumed'
                    : lastRun.trigger === 'new_media'
                      ? 'New media'
                      : 'Scheduled'}
                {lastRun.task && lastRun.task in TASK_LABELS
                  ? ` · ${TASK_LABELS[lastRun.task as MaintenanceTask]}`
                  : ''}
                {lastRun.canceled ? ' · Canceled' : lastRun.outcome === 'skipped' ? ' · Skipped' : ''})
              </span>
              <div className="flex flex-wrap items-center gap-3">
                {skippedTasks(lastRun)
                  // Chapter stills and scrubbing previews have their own messages below.
                  .filter((s) => s.task !== 'chapter_thumbnails' && s.task !== 'trickplay')
                  .map((s) => (
                    <span key={s.task} className="text-warning">
                      {taskLabel(s.task)} skipped ({s.reason})
                    </span>
                  ))}
                {lastRun.skipped_trickplay_busy && (
                  <span className="text-warning">
                    Scrubbing previews paused too long (playback never stopped); next pass continues
                  </span>
                )}
                {lastRun.ratings_synced && (
                  <span className="text-ink-secondary tabular-nums">
                    Ratings synced (IMDb {lastRun.ratings_imdb_matched ?? 0}
                    {lastRun.ratings_mdblist_fetched ? ` · MDBList ${lastRun.ratings_mdblist_fetched}` : ''})
                  </span>
                )}
                {(lastRun.trickplay_total ?? 0) > 0 && (
                  <span className="text-ink-secondary tabular-nums">
                    Scrubbing previews {lastRun.trickplay_existing ?? 0}/{lastRun.trickplay_total}
                    {(lastRun.trickplay_generated ?? 0) > 0 ? ` (+${lastRun.trickplay_generated} new)` : ''}
                    {(lastRun.trickplay_bytes ?? 0) > 0 ? ` · ${formatBytes(lastRun.trickplay_bytes ?? 0)} on disk` : ''}
                    {(lastRun.trickplay_failed ?? 0) > 0 ? ` · ${lastRun.trickplay_failed} unreadable` : ''}
                  </span>
                )}
                {status?.new_media_pending && (
                  <span className="text-muted">
                    New media found: chapter stills and scrubbing previews start once the server is idle
                  </span>
                )}
                {(lastRun.skipped_chapters_busy || status?.chapters_resume_pending) && (
                  <span className="text-warning">
                    {status?.chapters_resume_pending
                      ? 'Chapter stills paused, resumes automatically once playback ends'
                      : `Chapter stills paused (${
                          skippedTasks(lastRun).find((s) => s.task === 'chapter_thumbnails')?.reason ??
                          'scan or playback active'
                        })`}
                  </span>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-sm tabular-nums">
              <div>
                <span className="text-ink-secondary block text-xs">Orphaned artwork</span>
                <span className="text-ink font-medium">
                  {lastRun.artwork_files_removed} files
                  {lastRun.artwork_bytes_freed > 0
                    ? ` (${formatBytes(lastRun.artwork_bytes_freed)})`
                    : ''}
                </span>
              </div>
              <div>
                <span className="text-ink-secondary block text-xs">Transcode and subtitle cache</span>
                <span className="text-ink font-medium">
                  {lastRun.transcode_items_removed} items
                  {lastRun.transcode_bytes_freed > 0
                    ? ` (${formatBytes(lastRun.transcode_bytes_freed)})`
                    : ''}
                </span>
              </div>
              <div>
                <span className="text-ink-secondary block text-xs">Audit events pruned</span>
                <span className="text-ink font-medium">{lastRun.audit_events_pruned}</span>
              </div>
              <div>
                <span className="text-ink-secondary block text-xs">Chapter stills</span>
                <span className="text-ink font-medium">
                  {(() => {
                    const gen = lastRun.chapter_thumbnails_generated ?? 0;
                    const existing = lastRun.chapter_thumbnails_existing ?? 0;
                    const total = lastRun.chapter_thumbnails_total ?? 0;
                    const missing = lastRun.chapter_thumbnails_missing_files ?? 0;
                    if (!status?.config.generate_chapter_thumbnails && gen === 0 && total === 0) {
                      return 'Disabled';
                    }
                    if (total > 0) {
                      const pct = Math.round((existing / total) * 100);
                      return `${existing}/${total} (${pct}%)`;
                    }
                    return `${gen} ${gen === 1 ? 'still' : 'stills'}`;
                  })()}
                </span>
                {((lastRun.chapter_thumbnails_generated ?? 0) > 0 ||
                  (lastRun.chapter_thumbnails_missing_files ?? 0) > 0) && (
                  <span
                    className={`block text-xs ${
                      (lastRun.chapter_thumbnails_missing_files ?? 0) > 0
                        ? 'text-warning'
                        : 'text-ink-secondary'
                    }`}
                  >
                    {(lastRun.chapter_thumbnails_generated ?? 0) > 0
                      ? `+${lastRun.chapter_thumbnails_generated} new`
                      : ''}
                    {(lastRun.chapter_thumbnails_generated ?? 0) > 0 &&
                    (lastRun.chapter_thumbnails_missing_files ?? 0) > 0
                      ? ' · '
                      : ''}
                    {(lastRun.chapter_thumbnails_missing_files ?? 0) > 0
                      ? `${lastRun.chapter_thumbnails_missing_files} offline`
                      : ''}
                  </span>
                )}
                {(lastRun.chapter_thumbnails_failed ?? 0) > 0 && (
                  <span
                    className="block text-xs text-ink-secondary"
                    title="FFmpeg could not read a frame at these chapters. They are skipped until the file changes."
                  >
                    {lastRun.chapter_thumbnails_failed} unreadable
                  </span>
                )}
              </div>
              <div>
                <span className="text-ink-secondary block text-xs">SQLite optimize</span>
                <span className="text-ink font-medium">
                  {lastRun.database_optimized ? 'Completed' : 'Skipped'}
                </span>
              </div>
              <div>
                <span className="text-ink-secondary block text-xs">Database backup</span>
                <span className="text-ink font-medium">
                  {lastRun.database_backed_up ? 'Completed' : 'Skipped'}
                </span>
                {(lastRun.backups_bytes ?? 0) > 0 && (
                  <span className="block text-xs text-ink-secondary">
                    {formatBytes(lastRun.backups_bytes ?? 0)}
                    {(lastRun.backups_pruned ?? 0) > 0
                      ? ` · ${lastRun.backups_pruned} pruned`
                      : ''}
                  </span>
                )}
              </div>
            </div>
            {lastRun.errors && lastRun.errors.length > 0 && (
              <div className="pt-1.5 border-t border-tone/[0.06] flex items-start gap-1.5 text-[13px] text-warning">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{lastRun.errors.join(' · ')}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Customizable Schedule & Task Rules */}
      <form onSubmit={handleSave} className="space-y-6">
        <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Schedule and tasks</h2>
            <p className="text-sm text-ink-secondary mt-0.5">
              Enable or disable individual housekeeping tasks and customize retention windows.
            </p>
          </div>

          <div className="divide-y divide-tone/[0.08]">
            {/* Master Automatic Schedule */}
            <div className="py-4 first:pt-1 flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                <div className="text-sm font-medium text-ink">Automatic housekeeping</div>
                <p className="text-[13px] leading-relaxed text-ink-secondary">
                  Run enabled tasks automatically in the background. You can always trigger a pass
                  manually even when the schedule is paused.
                </p>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <TogglePill
                  loading={!status}
                  checked={cfg.enabled}
                  onChange={(enabled) => {
                    setCfg((prev) => ({ ...prev, enabled }));
                    clearFeedback();
                  }}
                  label="Toggle automatic housekeeping"
                />
              </div>
            </div>

            {/* Interval */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1 max-w-lg">
                <label
                  htmlFor="lune-maint-interval"
                  className="block text-sm font-medium text-ink"
                >
                  Run frequency (hours)
                </label>
                <p className="text-[13px] leading-relaxed text-ink-secondary">
                  How often automatic housekeeping runs (1–720 hours). Default: 24 hours (daily).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="inline-flex items-center gap-0.5 rounded-full bg-tone/[0.06] h-11 p-1">
                  {INTERVAL_PRESETS.map((p) => {
                    const active = Number.parseInt(intervalInput, 10) === p.hours;
                    return (
                      <button
                        key={p.hours}
                        type="button"
                        onClick={() => {
                          setIntervalInput(String(p.hours));
                          clearFeedback();
                        }}
                        className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                          active ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <input
                  id="lune-maint-interval"
                  type="number"
                  min={1}
                  max={720}
                  step={1}
                  inputMode="numeric"
                  disabled={!cfg.enabled}
                  value={intervalInput}
                  onChange={(e) => {
                    setIntervalInput(e.target.value);
                    clearFeedback();
                  }}
                  className="w-20 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
                <span className="text-sm text-ink-secondary">hrs</span>
              </div>
            </div>

            {/* Preferred Run Time */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="space-y-1 max-w-lg">
                <label
                  htmlFor="lune-maint-time"
                  className="block text-sm font-medium text-ink"
                >
                  Preferred run time
                </label>
                <p className="text-[13px] leading-relaxed text-ink-secondary">
                  Pin automatic housekeeping to an off-peak local time so it doesn&apos;t drift with
                  container restarts
                  {status?.server_timezone ? ` (server time: ${status.server_timezone})` : ''}.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div
                  role="group"
                  aria-label="Maintenance time mode"
                  className="inline-flex items-center gap-0.5 rounded-full bg-tone/[0.06] h-11 p-1"
                >
                  <button
                    type="button"
                    disabled={!cfg.enabled}
                    aria-pressed={useFixedTime}
                    onClick={() => {
                      setUseFixedTime(true);
                      if (!scheduleTimeInput) setScheduleTimeInput('03:00');
                      clearFeedback();
                    }}
                    className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 disabled:opacity-50 ${
                      useFixedTime ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Fixed time
                  </button>
                  <button
                    type="button"
                    disabled={!cfg.enabled}
                    aria-pressed={!useFixedTime}
                    onClick={() => {
                      setUseFixedTime(false);
                      clearFeedback();
                    }}
                    className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 disabled:opacity-50 ${
                      !useFixedTime ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Rolling
                  </button>
                </div>

                {useFixedTime && (
                  <input
                    id="lune-maint-time"
                    type="time"
                    disabled={!cfg.enabled}
                    value={scheduleTimeInput}
                    onChange={(e) => {
                      setScheduleTimeInput(e.target.value);
                      clearFeedback();
                    }}
                    className="rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                )}
              </div>
            </div>

            {/* Orphaned Artwork Cleanup */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <label
                    htmlFor="lune-maint-artwork-grace"
                    className="block text-sm font-medium text-ink"
                  >
                    Orphaned artwork cleanup
                  </label>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Removes cached posters, backdrops, and cast portraits no longer referenced by any
                    library item. Skips automatically if a library scan is running or if a file is
                    newer than the grace window.
                  </p>
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={cfg.cleanup_orphaned_artwork}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, cleanup_orphaned_artwork: v }));
                      clearFeedback();
                    }}
                    label="Toggle orphaned artwork cleanup"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {cfg.cleanup_orphaned_artwork && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] text-ink-secondary">Grace</span>
                    <input
                      id="lune-maint-artwork-grace"
                      type="number"
                      min={1}
                      max={168}
                      step={1}
                      inputMode="numeric"
                      value={graceInput}
                      onChange={(e) => {
                        setGraceInput(e.target.value);
                        clearFeedback();
                      }}
                      className="w-16 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <span className="text-sm text-ink-secondary">hrs</span>
                  </div>
                )}
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={cfg.cleanup_orphaned_artwork}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, cleanup_orphaned_artwork: v }));
                      clearFeedback();
                    }}
                    label="Toggle orphaned artwork cleanup"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('artwork')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'artwork' || status?.progress?.stage === 'artwork' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>

            {/* Transcode & Subtitle Cache Cleanup */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <label
                    htmlFor="lune-maint-sub-days"
                    className="block text-sm font-medium text-ink"
                  >
                    Transcode &amp; subtitle cache cleanup
                  </label>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Removes abandoned transcode folders (never touching active streams) and extracted
                    embedded `.vtt` subtitle caches older than the retention window.
                  </p>
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={cfg.cleanup_transcode_cache}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, cleanup_transcode_cache: v }));
                      clearFeedback();
                    }}
                    label="Toggle transcode and subtitle cache cleanup"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {cfg.cleanup_transcode_cache && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] text-ink-secondary">Sub cache</span>
                    <input
                      id="lune-maint-sub-days"
                      type="number"
                      min={1}
                      max={365}
                      step={1}
                      inputMode="numeric"
                      value={subDaysInput}
                      onChange={(e) => {
                        setSubDaysInput(e.target.value);
                        clearFeedback();
                      }}
                      className="w-16 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <span className="text-sm text-ink-secondary">days</span>
                  </div>
                )}
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={cfg.cleanup_transcode_cache}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, cleanup_transcode_cache: v }));
                      clearFeedback();
                    }}
                    label="Toggle transcode and subtitle cache cleanup"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('transcode_cache')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'transcode_cache' || status?.progress?.stage === 'transcode_cache' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>

            {/* Audit Log Retention */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <label
                    htmlFor="lune-maint-audit-days"
                    className="block text-sm font-medium text-ink"
                  >
                    Audit log retention
                  </label>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Prunes security and activity audit events older than the retention window (7–3650
                    days) to keep the database compact.
                  </p>
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={cfg.prune_audit_logs}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, prune_audit_logs: v }));
                      clearFeedback();
                    }}
                    label="Toggle audit log retention"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {cfg.prune_audit_logs && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] text-ink-secondary">Keep</span>
                    <input
                      id="lune-maint-audit-days"
                      type="number"
                      min={7}
                      max={3650}
                      step={1}
                      inputMode="numeric"
                      value={auditDaysInput}
                      onChange={(e) => {
                        setAuditDaysInput(e.target.value);
                        clearFeedback();
                      }}
                      className="w-20 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <span className="text-sm text-ink-secondary">days</span>
                  </div>
                )}
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={cfg.prune_audit_logs}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, prune_audit_logs: v }));
                      clearFeedback();
                    }}
                    label="Toggle audit log retention"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('audit')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'audit' || status?.progress?.stage === 'audit' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>

            {/* Generate Chapter Stills */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <div className="text-sm font-medium text-ink">Generate chapter stills</div>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Extracts 480p JPEG stills at chapter keyframes during off-peak maintenance.
                    Automatically pauses during active streams or library scans.
                  </p>
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={cfg.generate_chapter_thumbnails}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, generate_chapter_thumbnails: v }));
                      clearFeedback();
                    }}
                    label="Toggle chapter stills generation"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={cfg.generate_chapter_thumbnails}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, generate_chapter_thumbnails: v }));
                      clearFeedback();
                    }}
                    label="Toggle chapter stills generation"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('chapter_thumbnails')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'chapter_thumbnails' || status?.progress?.stage === 'chapter_thumbnails' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>

            {/* Scrubbing Previews (Trickplay) */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <div className="text-sm font-medium text-ink">Generate scrubbing previews</div>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Builds timeline preview thumbnails shown while scrubbing. Built to stay small
                    and cheap: decodes keyframes only, single-threaded at background priority, and
                    paused whenever someone is streaming or a library scan runs. Thumbnails are packed
                    into AVIF sprite sheets (WebP or JPEG if this server's FFmpeg can't encode AVIF),
                    and repeated frames such as static shots, black screens and credits are stored
                    once. Titles are only rebuilt when the file or these settings change.
                  </p>
                  {cfg.generate_trickplay && (
                    <div className="flex flex-wrap items-center gap-2 pt-1.5">
                      <label className="flex items-center gap-1.5 text-[13px] text-ink-secondary">
                        Every
                        <select
                          value={cfg.trickplay_interval_seconds ?? 10}
                          onChange={(e) => {
                            setCfg((prev) => ({ ...prev, trickplay_interval_seconds: Number(e.target.value) }));
                            clearFeedback();
                          }}
                          className="rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {TRICKPLAY_INTERVALS.map((sec) => (
                            <option key={sec} value={sec}>
                              {sec}s
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex items-center gap-1.5 text-[13px] text-ink-secondary">
                        Size
                        <select
                          value={cfg.trickplay_width ?? 320}
                          onChange={(e) => {
                            setCfg((prev) => ({ ...prev, trickplay_width: Number(e.target.value) }));
                            clearFeedback();
                          }}
                          className="rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {TRICKPLAY_WIDTHS.map((w) => (
                            <option key={w.px} value={w.px}>
                              {w.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <span className="text-xs text-ink-secondary">Changing these rebuilds every title.</span>
                    </div>
                  )}
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={Boolean(cfg.generate_trickplay)}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, generate_trickplay: v }));
                      clearFeedback();
                    }}
                    label="Toggle scrubbing preview generation"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={Boolean(cfg.generate_trickplay)}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, generate_trickplay: v }));
                      clearFeedback();
                    }}
                    label="Toggle scrubbing preview generation"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('trickplay')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'trickplay' || status?.progress?.stage === 'trickplay' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>

            {/* External Ratings */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <div className="text-sm font-medium text-ink">External ratings</div>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Refreshes IMDb ratings, plus Rotten Tomatoes and Metacritic when an MDBList key is set. Sources are
                    configured under Libraries.
                  </p>
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={cfg.sync_external_ratings ?? true}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, sync_external_ratings: v }));
                      clearFeedback();
                    }}
                    label="Toggle external ratings sync"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={cfg.sync_external_ratings ?? true}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, sync_external_ratings: v }));
                      clearFeedback();
                    }}
                    label="Toggle external ratings sync"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('ratings')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'ratings' || status?.progress?.stage === 'ratings' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>

            {/* SQLite Optimization */}
            <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <div className="text-sm font-medium text-ink">SQLite optimization</div>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Runs non-blocking query planner statistics updates (<code>PRAGMA optimize</code>)
                    and a passive WAL checkpoint without locking active readers or writers.
                  </p>
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={cfg.optimize_database}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, optimize_database: v }));
                      clearFeedback();
                    }}
                    label="Toggle SQLite optimization"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={cfg.optimize_database}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, optimize_database: v }));
                      clearFeedback();
                    }}
                    label="Toggle SQLite optimization"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('optimize_db')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'optimize_db' || status?.progress?.stage === 'optimize_db' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>

            {/* Automated SQLite Backups */}
            <div className="py-4 last:pb-1 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start justify-between gap-4 min-w-0 flex-1">
                <div className="min-w-0 flex-1 space-y-1 max-w-lg">
                  <label
                    htmlFor="lune-maint-backup-retention"
                    className="block text-sm font-medium text-ink"
                  >
                    Database backups
                  </label>
                  <p className="text-[13px] leading-relaxed text-ink-secondary">
                    Creates a consistent online SQLite snapshot (<code>VACUUM INTO</code>) during each
                    maintenance pass and prunes the oldest scheduled backups beyond the retention
                    count (1–90).
                  </p>
                </div>
                <div className="sm:hidden shrink-0">
                  <TogglePill
                    loading={!status}
                    checked={cfg.backup_database ?? true}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, backup_database: v }));
                      clearFeedback();
                    }}
                    label="Toggle automated database backups"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {(cfg.backup_database ?? true) && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] text-ink-secondary">Keep</span>
                    <input
                      id="lune-maint-backup-retention"
                      type="number"
                      min={1}
                      max={90}
                      step={1}
                      inputMode="numeric"
                      value={backupRetentionInput}
                      onChange={(e) => {
                        setBackupRetentionInput(e.target.value);
                        clearFeedback();
                      }}
                      className="w-16 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <span className="text-sm text-ink-secondary">backups</span>
                  </div>
                )}
                <div className="hidden sm:block">
                  <TogglePill
                    loading={!status}
                    checked={cfg.backup_database ?? true}
                    onChange={(v) => {
                      setCfg((prev) => ({ ...prev, backup_database: v }));
                      clearFeedback();
                    }}
                    label="Toggle automated database backups"
                  />
                </div>
                <button
                  type="button"
                  disabled={runningNow || status?.running}
                  onClick={() => void handleRunNow('backup')}
                  className={TONAL_PILL}
                >
                  {runningTask === 'backup' || status?.progress?.stage === 'backup' ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  )}
                  Run
                </button>
              </div>
            </div>
          </div>

          {err && (
            <div className="rounded-2xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
              {err}
            </div>
          )}

          {feedback && (
            <div
              role="status"
              className={
                feedbackWarn
                  ? 'rounded-2xl bg-warning/10 border border-warning/25 px-3.5 py-2.5 text-sm text-warning flex items-center gap-2'
                  : 'rounded-2xl bg-healthy/10 border border-healthy/25 px-3.5 py-2.5 text-sm text-healthy flex items-center gap-2'
              }
            >
              {feedbackWarn ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-tone/[0.08]">
            <div className="flex items-center gap-1.5 text-[13px] text-ink-secondary">
              <Info className="w-3.5 h-3.5 shrink-0" />
              Changes take effect immediately without restarting the server.
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              Save settings
            </button>
          </div>
        </div>
      </form>

      {/* Database Backups & Restore Card */}
      <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-0.5 max-w-xl">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Database backups and restore</h2>
              {backups && backups.total_bytes > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-canvas border border-hairline text-xs font-medium text-ink-secondary tabular-nums">
                  {backups.backups.length}{' '}
                  {backups.backups.length === 1 ? 'file' : 'files'} ·{' '}
                  {formatBytes(backups.total_bytes)}
                </span>
              )}
            </div>
            <p className="text-sm text-ink-secondary">
              Download safe online snapshots of <span className="font-mono">lune.db</span> or stage
              a validated backup to restore on next server restart. Backups contain secrets and are
              stored owner-only (<span className="font-mono">0600</span>).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={uploadInputRef}
              type="file"
              accept=".db,.sqlite,.sqlite3"
              onChange={(e) => void handleUploadRestoreFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploadingRestore}
              onClick={() => uploadInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-50 text-ink text-sm font-medium h-11 px-3.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {uploadingRestore ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              {uploadingRestore ? 'Validating…' : 'Upload backup…'}
            </button>
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => void handleCreateBackup()}
              className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold h-11 px-3.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {backupBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <DatabaseBackup className="w-3.5 h-3.5" />
              )}
              {backupBusy ? 'Backing up…' : 'Back up now'}
            </button>
          </div>
        </div>

        {backupErr && (
          <div className="rounded-2xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
            {backupErr}
          </div>
        )}

        {backupFeedback && (
          <div
            role="status"
            className="rounded-2xl bg-healthy/10 border border-healthy/25 px-3.5 py-2.5 text-sm text-healthy flex items-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{backupFeedback}</span>
          </div>
        )}

        {loading && !backups ? (
          <div aria-busy="true" className="rounded-2xl bg-canvas border border-tone/[0.06] px-4 py-6 animate-pulse">
            <div className="h-3.5 w-48 mx-auto rounded-full bg-tone/[0.08]" />
          </div>
        ) : !backups || backups.backups.length === 0 ? (
          <div className="rounded-2xl bg-canvas border border-tone/[0.06] px-4 py-6 text-center text-sm text-ink-secondary">
            No database backups yet. Click <span className="text-ink font-medium">Back up now</span>{' '}
            or enable automatic Database Backups above.
          </div>
        ) : (
          <div className="divide-y divide-tone/[0.06] rounded-2xl border border-tone/[0.08] overflow-hidden">
            {backups.backups.map((b) => {
              const isPreRestore = b.kind === 'pre_restore';
              const confirmingRestore = confirmRestoreName === b.name;
              const confirmingDelete = confirmDeleteName === b.name;
              const busyRestore = restoreBusyName === b.name;
              const busyDelete = deleteBusyName === b.name;

              return (
                <div key={b.name} className="bg-canvas/60 px-3.5 py-3 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-sm font-medium text-ink truncate">
                          {b.name}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                            isPreRestore
                              ? 'bg-warning/15 text-warning'
                              : 'bg-tone/10 text-ink-secondary'
                          }`}
                        >
                          {isPreRestore ? 'Pre-restore' : 'Backup'}
                        </span>
                      </div>
                      <div className="text-[13px] text-ink-secondary mt-0.5 tabular-nums">
                        {formatTimestamp(b.created_at)} · {formatBytes(b.size_bytes)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <a
                        href={api.adminBackupDownloadUrl(b.name)}
                        download={b.name}
                        className={TONAL_PILL}
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </a>
                      <button
                        type="button"
                        disabled={Boolean(restoreBusyName || deleteBusyName)}
                        onClick={() => {
                          setConfirmDeleteName(null);
                          setConfirmRestoreName(confirmingRestore ? null : b.name);
                          setBackupErr('');
                        }}
                        className={TONAL_PILL}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Restore
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(restoreBusyName || deleteBusyName)}
                        onClick={() => {
                          setConfirmRestoreName(null);
                          setConfirmDeleteName(confirmingDelete ? null : b.name);
                          setBackupErr('');
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] hover:bg-danger/15 disabled:opacity-40 text-ink-secondary hover:text-danger text-sm font-medium h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>

                  {confirmingRestore && (
                    <div className="rounded-2xl bg-warning/10 border border-warning/30 px-3 py-2.5 text-[13px] text-warning flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <span>
                        Staging this backup will replace <span className="font-mono">lune.db</span>{' '}
                        on the next server restart. A pre-restore safety backup of your current
                        database will be saved automatically first.
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyRestore}
                          onClick={() => setConfirmRestoreName(null)}
                          className="rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-ink-secondary text-sm font-medium h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={busyRestore}
                          onClick={() => void handleStageRestore(b.name)}
                          className="inline-flex items-center gap-1 rounded-full bg-warning/20 hover:bg-warning/30 border-warning/40 disabled:opacity-50 text-warning text-sm font-semibold h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {busyRestore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Stage restore
                        </button>
                      </div>
                    </div>
                  )}

                  {confirmingDelete && (
                    <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2.5 text-[13px] text-danger flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <span>
                        Permanently delete <span className="font-mono">{b.name}</span>? This cannot
                        be undone.
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyDelete}
                          onClick={() => setConfirmDeleteName(null)}
                          className="rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-ink-secondary text-sm font-medium h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={busyDelete}
                          onClick={() => void handleDeleteBackup(b.name)}
                          className="inline-flex items-center gap-1 rounded-full bg-danger/20 hover:bg-danger/30 border-danger/40 disabled:opacity-50 text-danger text-sm font-semibold h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {busyDelete && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Delete backup
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
