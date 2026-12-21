import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  DatabaseBackup,
  Download,
  Loader2,
  Play,
  RotateCcw,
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
  type MaintenanceRunReport,
  type MaintenanceStatus,
  type MaintenanceTask,
  type RatingsStatus,
} from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { Switch } from '../Switch';
import {
  MAINTENANCE_TASKS,
  TASK_NAMES,
  describeMaintenanceHeadline,
  describeTaskState,
  formatPastDay,
  ratingsErrorSummary,
  ratingsLastWorkedAt,
  ratingsSyncHasError,
  resolveTaskResult,
} from './maintenanceFormat';
import { PANEL, StatusDot, TONAL_PILL } from './ui';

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
  { px: 240, label: 'Compact, 240px' },
  { px: 320, label: 'Standard, 320px' },
  { px: 480, label: 'Sharp, 480px' },
];

const INTERVAL_PRESETS: { label: string; hours: number }[] = [
  { label: '12 hours', hours: 12 },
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

function taskEnabledInConfig(task: MaintenanceTask, cfg: MaintenanceConfig): boolean {
  switch (task) {
    case 'artwork':
      return cfg.cleanup_orphaned_artwork;
    case 'transcode_cache':
      return cfg.cleanup_transcode_cache;
    case 'audit':
      return cfg.prune_audit_logs;
    case 'chapter_thumbnails':
      return cfg.generate_chapter_thumbnails;
    case 'trickplay':
      return Boolean(cfg.generate_trickplay);
    case 'ratings':
      return cfg.sync_external_ratings ?? true;
    case 'optimize_db':
      return cfg.optimize_database;
    case 'backup':
      return cfg.backup_database ?? true;
  }
}

function withTaskEnabled(task: MaintenanceTask, cfg: MaintenanceConfig, enabled: boolean): MaintenanceConfig {
  switch (task) {
    case 'artwork':
      return { ...cfg, cleanup_orphaned_artwork: enabled };
    case 'transcode_cache':
      return { ...cfg, cleanup_transcode_cache: enabled };
    case 'audit':
      return { ...cfg, prune_audit_logs: enabled };
    case 'chapter_thumbnails':
      return { ...cfg, generate_chapter_thumbnails: enabled };
    case 'trickplay':
      return { ...cfg, generate_trickplay: enabled };
    case 'ratings':
      return { ...cfg, sync_external_ratings: enabled };
    case 'optimize_db':
      return { ...cfg, optimize_database: enabled };
    case 'backup':
      return { ...cfg, backup_database: enabled };
  }
}

function taskSubtitle(task: MaintenanceTask, cfg: MaintenanceConfig): string {
  if (task === 'audit') return `Keeps ${cfg.audit_retention_days} days`;
  if (task === 'backup') {
    const n = cfg.backup_retention_count ?? 7;
    return `Keeps the newest ${n}`;
  }
  return MAINTENANCE_TASKS.find((t) => t.id === task)?.shortDescription ?? '';
}

function describeManualRun(label: string, run: MaintenanceRunReport | undefined): { text: string; warn: boolean } {
  if (!run) return { text: `${label} finished.`, warn: false };
  if (run.canceled || run.outcome === 'canceled') return { text: `${label} cancelled.`, warn: true };
  const skipped = run.skipped ?? [];
  if (skipped.length === 0 && run.errors?.length) {
    return { text: `${label} finished with errors: ${run.errors.join('; ')}`, warn: true };
  }
  if (skipped.length === 0) return { text: `${label} finished.`, warn: false };
  const reasons = skipped
    .map((s) => `${s.task in TASK_NAMES ? TASK_NAMES[s.task as MaintenanceTask] : s.task}: ${s.reason}`)
    .join('; ');
  const allSkipped = run.outcome ? run.outcome === 'skipped' : Boolean(run.task);
  return {
    text: allSkipped ? `${label} paused (${reasons}).` : `${label} finished with paused tasks (${reasons}).`,
    warn: true,
  };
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
  const [ratingsStatus, setRatingsStatus] = useState<RatingsStatus | null>(null);

  // Schedule editor (in-place inside Status panel)
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [intervalInput, setIntervalInput] = useState('24');
  const [useFixedTime, setUseFixedTime] = useState(true);
  const [scheduleTimeInput, setScheduleTimeInput] = useState('03:00');
  const [scheduleErr, setScheduleErr] = useState('');
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Per-task expanded drawer & inputs
  const [expandedTask, setExpandedTask] = useState<MaintenanceTask | null>(null);
  const [graceInput, setGraceInput] = useState('24');
  const [subDaysInput, setSubDaysInput] = useState('30');
  const [auditDaysInput, setAuditDaysInput] = useState('90');
  const [backupRetentionInput, setBackupRetentionInput] = useState('7');
  const [savingTask, setSavingTask] = useState<MaintenanceTask | null>(null);
  const [taskErr, setTaskErr] = useState<Partial<Record<MaintenanceTask, string>>>({});
  const [taskSaved, setTaskSaved] = useState<MaintenanceTask | null>(null);

  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [runningNow, setRunningNow] = useState(false);
  const [runningTask, setRunningTask] = useState<MaintenanceTask | 'all' | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [runErr, setRunErr] = useState('');
  const [feedback, setFeedback] = useState('');
  const [feedbackWarn, setFeedbackWarn] = useState(false);

  // Backups card state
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
    setDraftEnabled(c.enabled);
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
      // Non-fatal
    }
  }

  async function refreshRatings() {
    try {
      const rs = await api.adminGetRatings();
      setRatingsStatus(rs);
    } catch {
      // Non-fatal
    }
  }

  async function loadInitial() {
    setLoading(true);
    setLoadErr('');
    try {
      const [res, list, rs] = await Promise.all([
        api.adminGetMaintenance(),
        api.adminListBackups().catch(() => null),
        api.adminGetRatings().catch(() => null),
      ]);
      hydrate(res);
      setBackups(list);
      setRatingsStatus(rs);
      syncStagedRestore(list, res);
      setLoaded(true);
    } catch (error) {
      setLoadErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t load maintenance settings.')
          : 'Couldn’t load maintenance settings.',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadErr('');
    Promise.all([
      api.adminGetMaintenance(),
      api.adminListBackups().catch(() => null),
      api.adminGetRatings().catch(() => null),
    ])
      .then(([res, list, rs]) => {
        if (!cancelled) {
          hydrate(res);
          setBackups(list);
          setRatingsStatus(rs);
          syncStagedRestore(list, res);
          setLoaded(true);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadErr(
            error instanceof ApiError
              ? formatServerError(error.message, 'Couldn’t load maintenance settings.')
              : 'Couldn’t load maintenance settings.',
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

  // Poll live status & progress while a pass is running.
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

  async function persistConfig(nextCfg: MaintenanceConfig, forTask?: MaintenanceTask): Promise<boolean> {
    if (forTask) {
      setSavingTask(forTask);
      setTaskErr((prev) => ({ ...prev, [forTask]: '' }));
    }
    try {
      const updated = await api.adminSaveMaintenanceConfig(nextCfg);
      hydrate(updated);
      if (forTask) {
        setTaskSaved(forTask);
        window.setTimeout(() => setTaskSaved((cur) => (cur === forTask ? null : cur)), 2000);
      }
      return true;
    } catch (error) {
      const msg =
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t save setting.')
          : 'Couldn’t save setting.';
      if (forTask) setTaskErr((prev) => ({ ...prev, [forTask]: msg }));
      else setScheduleErr(msg);
      return false;
    } finally {
      if (forTask) setSavingTask(null);
    }
  }

  async function handleSaveSchedule(e: FormEvent) {
    e.preventDefault();
    if (!loaded || savingSchedule) return;
    setScheduleErr('');

    const intervalHours = Number.parseInt(intervalInput.trim(), 10);
    if (!Number.isFinite(intervalHours) || intervalHours < 1 || intervalHours > 720) {
      setScheduleErr('Choose a frequency between 1 and 720 hours.');
      return;
    }
    const trimmedTime = useFixedTime ? scheduleTimeInput.trim() : '';
    if (useFixedTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmedTime)) {
      setScheduleErr('Enter a 24-hour time such as 03:00.');
      return;
    }

    setSavingSchedule(true);
    try {
      const ok = await persistConfig({
        ...cfg,
        enabled: draftEnabled,
        interval_hours: intervalHours,
        schedule_time: trimmedTime,
      });
      if (ok) {
        setScheduleOpen(false);
        setFeedbackWarn(false);
        setFeedback('Schedule updated.');
      }
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleToggleTask(task: MaintenanceTask, enabled: boolean) {
    const nextCfg = withTaskEnabled(task, cfg, enabled);
    setCfg(nextCfg);
    await persistConfig(nextCfg, task);
  }

  async function handleSaveTaskNumber(task: MaintenanceTask, e: FormEvent) {
    e.preventDefault();
    if (task === 'artwork') {
      const parsed = Number.parseInt(graceInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 168) {
        setTaskErr((prev) => ({ ...prev, artwork: 'Enter between 1 and 168 hours.' }));
        return;
      }
      await persistConfig({ ...cfg, artwork_grace_hours: parsed }, 'artwork');
      return;
    }
    if (task === 'transcode_cache') {
      const parsed = Number.parseInt(subDaysInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 365) {
        setTaskErr((prev) => ({ ...prev, transcode_cache: 'Enter between 1 and 365 days.' }));
        return;
      }
      await persistConfig({ ...cfg, subtitle_cache_days: parsed }, 'transcode_cache');
      return;
    }
    if (task === 'audit') {
      const parsed = Number.parseInt(auditDaysInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 7 || parsed > 3650) {
        setTaskErr((prev) => ({ ...prev, audit: 'Enter between 7 and 3650 days.' }));
        return;
      }
      await persistConfig({ ...cfg, audit_retention_days: parsed }, 'audit');
      return;
    }
    if (task === 'backup') {
      const parsed = Number.parseInt(backupRetentionInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 90) {
        setTaskErr((prev) => ({ ...prev, backup: 'Enter between 1 and 90 backups.' }));
        return;
      }
      await persistConfig({ ...cfg, backup_retention_count: parsed }, 'backup');
    }
  }

  async function handleRunNow(task?: MaintenanceTask) {
    setRunErr('');
    setFeedback('');
    setRunningNow(true);
    setRunningTask(task ?? 'all');
    setCanceling(false);
    try {
      const updated = await api.adminRunMaintenance(task);
      setStatus(updated);
      const label = task ? TASK_NAMES[task] : 'Maintenance';
      const result = describeManualRun(label, updated.last_run);
      setFeedback(result.text);
      setFeedbackWarn(result.warn);
      if (!task || task === 'backup') {
        void refreshBackups();
      }
      if (!task || task === 'ratings') {
        void refreshRatings();
      }
    } catch (error) {
      setRunErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t start maintenance.')
          : 'Couldn’t start maintenance.',
      );
    } finally {
      setRunningNow(false);
      setRunningTask(null);
      setCanceling(false);
    }
  }

  async function handleCancelRun() {
    setRunErr('');
    setCanceling(true);
    try {
      const updated = await api.adminCancelMaintenance();
      setStatus(updated);
    } catch (error) {
      setRunErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t stop maintenance.')
          : 'Couldn’t stop maintenance.',
      );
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
      setBackupFeedback(`Saved ${res.backup.name} (${formatBytes(res.backup.size_bytes)}).`);
    } catch (error) {
      setBackupErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t create a backup.')
          : 'Couldn’t create a backup.',
      );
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
      setBackupFeedback(`Ready to restore ${staged.source_name}. Restart Lune to apply it.`);
    } catch (error) {
      setBackupErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t upload that backup file.')
          : 'Couldn’t upload that backup file.',
      );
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
      setBackupFeedback(`Ready to restore ${staged.source_name}. Restart Lune to apply it.`);
    } catch (error) {
      setBackupErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t stage that restore.')
          : 'Couldn’t stage that restore.',
      );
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
      setBackupFeedback('Pending database restore cancelled.');
    } catch (error) {
      setBackupErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t cancel the pending restore.')
          : 'Couldn’t cancel the pending restore.',
      );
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
      setBackupErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t delete that backup.')
          : 'Couldn’t delete that backup.',
      );
    } finally {
      setDeleteBusyName('');
    }
  }

  if (loading) {
    return (
      <div className={`${PANEL} p-8 flex items-center justify-center gap-2 text-sm text-ink-secondary`}>
        <Loader2 className="w-4 h-4 motion-safe:animate-spin" />
        Loading maintenance…
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="rounded-[24px] bg-surface border border-danger/30 p-6 flex flex-col items-center justify-center gap-3 text-center">
        <AlertTriangle className="w-5 h-5 text-danger" />
        <div className="space-y-1">
          <div className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Couldn’t load maintenance</div>
          <p className="text-sm text-danger">{loadErr || 'Check your connection to the server and try again.'}</p>
        </div>
        <button
          type="button"
          onClick={() => void loadInitial()}
          className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent text-sm font-semibold h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          Try again
        </button>
      </div>
    );
  }

  const isRunning = Boolean(status?.running || runningNow);
  const stagedRestore = backups?.staged_restore ?? status?.staged_restore;
  const headline = describeMaintenanceHeadline(status, cfg, runningNow, new Date(), ratingsStatus);

  return (
    <div className="space-y-6">
      {/* Pending Staged Restore Banner */}
      {stagedRestore && (
        <div className="rounded-[24px] bg-warning/10 border border-warning/30 p-5 text-sm text-warning flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="font-semibold">Database restore ready — restart Lune to apply</div>
              <p className="text-[13px] leading-relaxed">
                From <span className="font-mono">{stagedRestore.source_name}</span> (
                {formatBytes(stagedRestore.size_bytes)}) · {stagedRestore.metadata.user_count}{' '}
                {stagedRestore.metadata.user_count === 1 ? 'user' : 'users'},{' '}
                {stagedRestore.metadata.library_count}{' '}
                {stagedRestore.metadata.library_count === 1 ? 'library' : 'libraries'},{' '}
                {stagedRestore.metadata.media_item_count}{' '}
                {stagedRestore.metadata.media_item_count === 1 ? 'title' : 'titles'}. A safety copy of your current
                database will be saved first.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={cancelingRestore}
            onClick={() => void handleCancelStagedRestore()}
            className="inline-flex items-center gap-1.5 rounded-full bg-warning/15 hover:bg-warning/25 disabled:opacity-50 text-warning text-sm font-semibold h-11 px-4 transition-colors cursor-pointer shrink-0 self-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            {cancelingRestore ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
            Cancel restore
          </button>
        </div>
      )}

      {/* Overall Status + Schedule Panel (matches mockup top panel) */}
      <div ref={statusCardRef} className={`scroll-mt-20 ${PANEL} p-5 sm:p-6 space-y-4`}>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <StatusDot tone={headline.tone} pulse={headline.pulse} />
            <div className="min-w-0">
              <div className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{headline.title}</div>
              <div className="text-[13px] text-ink-secondary tabular-nums mt-0.5">{headline.subtitle}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isRunning ? (
              <button
                type="button"
                disabled={canceling}
                onClick={handleCancelRun}
                className="inline-flex items-center gap-1.5 rounded-full bg-danger/15 hover:bg-danger/25 disabled:opacity-50 text-danger text-sm font-semibold h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                {canceling ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button type="button" onClick={() => void handleRunNow()} className={TONAL_PILL}>
                Run all now
              </button>
            )}
            <button
              type="button"
              aria-expanded={scheduleOpen}
              onClick={() => {
                setScheduleOpen((open) => {
                  const next = !open;
                  if (next) {
                    setDraftEnabled(cfg.enabled);
                    setIntervalInput(String(cfg.interval_hours));
                    setUseFixedTime(Boolean(cfg.schedule_time && cfg.schedule_time.trim() !== ''));
                    setScheduleTimeInput(cfg.schedule_time?.trim() || '03:00');
                    setScheduleErr('');
                  }
                  return next;
                });
              }}
              className={`${TONAL_PILL} ${scheduleOpen ? 'bg-tone/16' : ''}`}
            >
              Change schedule
            </button>
          </div>
        </div>

        {/* Live progress bar while running */}
        {isRunning && (
          <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin text-telemetry shrink-0" />
                <span className="font-medium text-ink truncate">
                  {status?.progress?.label ?? 'Running maintenance…'}
                </span>
                {status?.progress && status.progress.total_steps > 1 && (
                  <span className="text-[13px] text-ink-secondary tabular-nums shrink-0">
                    Step {status.progress.step} of {status.progress.total_steps}
                  </span>
                )}
              </div>
              <span className="text-sm font-semibold text-ink tabular-nums">
                {status?.progress ? `${status.progress.percent}%` : '…'}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-tone/[0.08] overflow-hidden">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
                style={{ width: `${Math.max(4, status?.progress?.percent ?? 5)}%` }}
              />
            </div>
            {status?.progress?.detail && (
              <div className="text-[13px] text-ink-secondary truncate tabular-nums">{status.progress.detail}</div>
            )}
          </div>
        )}

        {/* New media queued notice */}
        {status?.new_media_pending && !isRunning && (
          <div className="text-[13px] text-ink-secondary">
            New titles were added recently — chapter pictures and scrubbing previews will build once the server is idle.
          </div>
        )}

        {/* Run error / feedback */}
        {runErr && (
          <div className="rounded-2xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
            {runErr}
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

        {/* In-place Schedule Editor */}
        {scheduleOpen && (
          <form
            onSubmit={handleSaveSchedule}
            noValidate
            className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-4"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-ink">Run automatically</div>
                <p className="text-[13px] text-ink-secondary mt-0.5">
                  Run enabled tasks in the background on a schedule. You can still run any task by hand when this is off.
                </p>
              </div>
              <Switch
                checked={draftEnabled}
                onChange={setDraftEnabled}
                label="Run maintenance automatically"
              />
            </div>

            <div className="pt-3 border-t border-tone/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <label htmlFor="maint-interval" className="text-sm font-medium text-ink">
                How often
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-0.5 rounded-full bg-tone/[0.06] h-11 p-1">
                  {INTERVAL_PRESETS.map((p) => {
                    const active = Number.parseInt(intervalInput, 10) === p.hours;
                    return (
                      <button
                        key={p.hours}
                        type="button"
                        disabled={!draftEnabled}
                        onClick={() => {
                          setIntervalInput(String(p.hours));
                          setScheduleErr('');
                        }}
                        className={`h-full px-3 rounded-full text-sm font-medium transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                          active ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <input
                  id="maint-interval"
                  type="number"
                  min={1}
                  max={720}
                  step={1}
                  inputMode="numeric"
                  disabled={!draftEnabled}
                  value={intervalInput}
                  onChange={(e) => {
                    setIntervalInput(e.target.value);
                    setScheduleErr('');
                  }}
                  className="w-20 rounded-xl bg-surface border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
                <span className="text-sm text-ink-secondary">hours</span>
              </div>
            </div>

            <div className="pt-3 border-t border-tone/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <label htmlFor="maint-time" className="block text-sm font-medium text-ink">
                  Time of day
                </label>
                {status?.server_timezone && (
                  <span className="text-xs text-ink-secondary">Server time ({status.server_timezone})</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Run time mode"
                  className="inline-flex items-center gap-0.5 rounded-full bg-tone/[0.06] h-11 p-1"
                >
                  <button
                    type="button"
                    disabled={!draftEnabled}
                    aria-pressed={useFixedTime}
                    onClick={() => {
                      setUseFixedTime(true);
                      if (!scheduleTimeInput) setScheduleTimeInput('03:00');
                      setScheduleErr('');
                    }}
                    className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                      useFixedTime ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Fixed time
                  </button>
                  <button
                    type="button"
                    disabled={!draftEnabled}
                    aria-pressed={!useFixedTime}
                    onClick={() => {
                      setUseFixedTime(false);
                      setScheduleErr('');
                    }}
                    className={`h-full px-3.5 rounded-full text-sm font-medium transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                      !useFixedTime ? 'bg-ink text-canvas' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Rolling
                  </button>
                </div>
                {useFixedTime && (
                  <input
                    id="maint-time"
                    type="time"
                    disabled={!draftEnabled}
                    value={scheduleTimeInput}
                    onChange={(e) => {
                      setScheduleTimeInput(e.target.value);
                      setScheduleErr('');
                    }}
                    className="rounded-xl bg-surface border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                )}
              </div>
            </div>

            {scheduleErr && <p className="text-xs text-danger">{scheduleErr}</p>}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-tone/[0.08]">
              <button
                type="button"
                disabled={savingSchedule}
                onClick={() => setScheduleOpen(false)}
                className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSchedule}
                className="rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                {savingSchedule ? 'Saving…' : 'Save schedule'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Eight Compact Task Rows with In-Place Settings (matches mockup!) */}
      <div className={`${PANEL} px-5 sm:px-6 py-2`}>
        <div className="divide-y divide-tone/[0.08]">
          {MAINTENANCE_TASKS.map((task) => {
            const enabled = taskEnabledInConfig(task.id, cfg);
            const state = describeTaskState(task.id, status, runningTask, enabled, new Date(), ratingsStatus);
            const result = resolveTaskResult(task.id, status);
            const isOpen = expandedTask === task.id;
            const isThisRunning =
              runningTask === task.id || (Boolean(status?.running) && status?.progress?.stage === task.id);
            const errMsg = taskErr[task.id];

            const summaryColor =
              state.tone === 'danger'
                ? 'text-danger'
                : state.tone === 'warning'
                  ? 'text-warning'
                  : state.tone === 'live'
                    ? 'text-telemetry'
                    : 'text-ink-secondary';

            return (
              <div key={task.id}>
                <div className="py-3.5 flex items-center gap-3">
                  <StatusDot tone={state.tone} pulse={state.pulse} />

                  {/* Expandable title + subtitle (desktop) / title + result (phone) */}
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedTask((cur) => (cur === task.id ? null : task.id))}
                    className="flex-1 min-w-0 text-left cursor-pointer rounded-lg py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <div className="text-sm font-semibold text-ink truncate">{task.name}</div>
                    <div className="hidden sm:block text-[13px] text-ink-secondary truncate mt-0.5">
                      {taskSubtitle(task.id, cfg)}
                    </div>
                    <div className={`sm:hidden text-[13px] truncate tabular-nums mt-0.5 ${summaryColor}`}>
                      {state.summary}
                    </div>
                  </button>

                  {/* Desktop last-result column */}
                  <div
                    className={`hidden sm:block sm:w-44 lg:w-52 text-[13px] tabular-nums truncate shrink-0 ${summaryColor}`}
                    title={state.detailNote || state.summary}
                  >
                    {state.summary}
                  </div>

                  {/* Desktop single-task Run pill */}
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => void handleRunNow(task.id)}
                    className="hidden sm:inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 shrink-0"
                  >
                    {isThisRunning && <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />}
                    Run
                  </button>

                  {/* Task switch */}
                  <Switch
                    checked={enabled}
                    disabled={savingTask === task.id}
                    onChange={(next) => void handleToggleTask(task.id, next)}
                    label={`Toggle ${task.name}`}
                  />

                  {/* Expand / collapse chevron */}
                  <button
                    type="button"
                    aria-label={`${isOpen ? 'Hide' : 'Show'} settings for ${task.name}`}
                    aria-expanded={isOpen}
                    onClick={() => setExpandedTask((cur) => (cur === task.id ? null : task.id))}
                    className="lune-hit inline-flex items-center justify-center w-8 h-8 -mr-1.5 rounded-full text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    {isOpen ? (
                      <ChevronDown className="w-[17px] h-[17px]" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="w-[17px] h-[17px]" aria-hidden="true" />
                    )}
                  </button>
                </div>

                {/* Inline row save error when collapsed */}
                {errMsg && !isOpen && (
                  <p className="pb-3 sm:pl-6 text-xs text-danger">{errMsg}</p>
                )}

                {/* In-place task settings & details drawer */}
                {isOpen && (
                  <div className="mb-3.5 sm:ml-6 rounded-2xl bg-canvas border border-tone/[0.06] p-4 space-y-3 text-sm">
                    <div className="flex items-start justify-between gap-3 sm:hidden">
                      <p className="text-[13px] text-ink-secondary leading-relaxed">
                        {taskSubtitle(task.id, cfg)}
                      </p>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => void handleRunNow(task.id)}
                        className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {isThisRunning ? (
                          <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        )}
                        Run
                      </button>
                    </div>

                    {state.detailNote && (
                      <p className={`text-[13px] ${state.tone === 'danger' ? 'text-danger' : 'text-ink-secondary'}`}>
                        {state.detailNote}
                      </p>
                    )}

                    {/* Task-specific controls */}
                    {task.id === 'artwork' && (
                      <form
                        onSubmit={(e) => void handleSaveTaskNumber('artwork', e)}
                        noValidate
                        className="flex flex-wrap items-center gap-3"
                      >
                        <label htmlFor="maint-artwork-grace" className="text-[13px] text-ink-secondary">
                          Wait before deleting
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="maint-artwork-grace"
                            type="number"
                            min={1}
                            max={168}
                            step={1}
                            inputMode="numeric"
                            value={graceInput}
                            onChange={(e) => {
                              setGraceInput(e.target.value);
                              setTaskErr((prev) => ({ ...prev, artwork: '' }));
                            }}
                            className="w-20 rounded-xl bg-surface border border-tone/12 h-10 px-3 text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          />
                          <span className="text-[13px] text-ink-secondary">hours</span>
                          <button
                            type="submit"
                            disabled={savingTask === 'artwork'}
                            className="h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink cursor-pointer disabled:opacity-50"
                          >
                            {savingTask === 'artwork' ? 'Saving…' : taskSaved === 'artwork' ? 'Saved' : 'Save'}
                          </button>
                        </div>
                        <span className="text-xs text-ink-secondary">
                          Skips automatically while a library scan is running.
                        </span>
                      </form>
                    )}

                    {task.id === 'transcode_cache' && (
                      <form
                        onSubmit={(e) => void handleSaveTaskNumber('transcode_cache', e)}
                        noValidate
                        className="flex flex-wrap items-center gap-3"
                      >
                        <label htmlFor="maint-sub-days" className="text-[13px] text-ink-secondary">
                          Keep extracted subtitles for
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="maint-sub-days"
                            type="number"
                            min={1}
                            max={365}
                            step={1}
                            inputMode="numeric"
                            value={subDaysInput}
                            onChange={(e) => {
                              setSubDaysInput(e.target.value);
                              setTaskErr((prev) => ({ ...prev, transcode_cache: '' }));
                            }}
                            className="w-20 rounded-xl bg-surface border border-tone/12 h-10 px-3 text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          />
                          <span className="text-[13px] text-ink-secondary">days</span>
                          <button
                            type="submit"
                            disabled={savingTask === 'transcode_cache'}
                            className="h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink cursor-pointer disabled:opacity-50"
                          >
                            {savingTask === 'transcode_cache'
                              ? 'Saving…'
                              : taskSaved === 'transcode_cache'
                                ? 'Saved'
                                : 'Save'}
                          </button>
                        </div>
                        <span className="text-xs text-ink-secondary">Active streams are never touched.</span>
                      </form>
                    )}

                    {task.id === 'audit' && (
                      <form
                        onSubmit={(e) => void handleSaveTaskNumber('audit', e)}
                        noValidate
                        className="flex flex-wrap items-center gap-3"
                      >
                        <label htmlFor="maint-audit-days" className="text-[13px] text-ink-secondary">
                          Keep activity for
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="maint-audit-days"
                            type="number"
                            min={7}
                            max={3650}
                            step={1}
                            inputMode="numeric"
                            value={auditDaysInput}
                            onChange={(e) => {
                              setAuditDaysInput(e.target.value);
                              setTaskErr((prev) => ({ ...prev, audit: '' }));
                            }}
                            className="w-24 rounded-xl bg-surface border border-tone/12 h-10 px-3 text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          />
                          <span className="text-[13px] text-ink-secondary">days</span>
                          <button
                            type="submit"
                            disabled={savingTask === 'audit'}
                            className="h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink cursor-pointer disabled:opacity-50"
                          >
                            {savingTask === 'audit' ? 'Saving…' : taskSaved === 'audit' ? 'Saved' : 'Save'}
                          </button>
                        </div>
                        <span className="text-xs text-ink-secondary">Between 7 and 3,650 days.</span>
                      </form>
                    )}

                    {task.id === 'chapter_thumbnails' && (
                      <div className="space-y-1.5 text-[13px] text-ink-secondary">
                        <p>
                          Extracts chapter pictures in the background and pauses automatically while anyone is watching
                          or a library is scanning.
                        </p>
                        {result && ((result.generated ?? 0) > 0 || (result.missing_files ?? 0) > 0 || (result.failed ?? 0) > 0) && (
                          <p className="tabular-nums text-ink">
                            {[
                              (result.generated ?? 0) > 0 ? `+${result.generated} built on last run` : '',
                              (result.missing_files ?? 0) > 0 ? `${result.missing_files} files offline` : '',
                              (result.failed ?? 0) > 0 ? `${result.failed} unreadable` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                    )}

                    {task.id === 'trickplay' && (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                          <label className="inline-flex items-center gap-2.5 text-[13px] text-ink-secondary">
                            <span>One every</span>
                            <select
                              disabled={savingTask === 'trickplay'}
                              value={cfg.trickplay_interval_seconds ?? 10}
                              onChange={(e) => {
                                const next = { ...cfg, trickplay_interval_seconds: Number(e.target.value) };
                                setCfg(next);
                                void persistConfig(next, 'trickplay');
                              }}
                              className="rounded-xl bg-surface border border-tone/12 h-11 px-3 text-sm tabular-nums text-ink cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              {TRICKPLAY_INTERVALS.map((sec) => (
                                <option key={sec} value={sec}>
                                  {sec} seconds
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="inline-flex items-center gap-2.5 text-[13px] text-ink-secondary">
                            <span>Size</span>
                            <select
                              disabled={savingTask === 'trickplay'}
                              value={cfg.trickplay_width ?? 320}
                              onChange={(e) => {
                                const next = { ...cfg, trickplay_width: Number(e.target.value) };
                                setCfg(next);
                                void persistConfig(next, 'trickplay');
                              }}
                              className="rounded-xl bg-surface border border-tone/12 h-11 px-3 text-sm tabular-nums text-ink cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              {TRICKPLAY_WIDTHS.map((w) => (
                                <option key={w.px} value={w.px}>
                                  {w.label}
                                </option>
                              ))}
                            </select>
                          </label>

                          <span className="text-xs text-ink-secondary">
                            Changing either one rebuilds every title.
                            {taskSaved === 'trickplay' ? ' Saved.' : ''}
                          </span>
                        </div>
                        {result && ((result.total_bytes ?? 0) > 0 || (result.failed ?? 0) > 0) && (
                          <p className="text-xs text-ink-secondary tabular-nums">
                            {[
                              (result.total_bytes ?? 0) > 0 ? `${formatBytes(result.total_bytes ?? 0)} on disk` : '',
                              (result.failed ?? 0) > 0 ? `${result.failed} unreadable` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                    )}

                    {task.id === 'ratings' && (
                      <div className="space-y-1.5 text-[13px] text-ink-secondary">
                        <p>
                          Refreshes IMDb scores, plus Rotten Tomatoes and Metacritic when an MDBList key is set up under
                          Libraries.
                        </p>
                        {(() => {
                          const workedAt = ratingsLastWorkedAt(ratingsStatus);
                          const workedWhen = workedAt ? formatPastDay(workedAt) : '';
                          const failed = ratingsSyncHasError(ratingsStatus?.last_sync);
                          const errText = ratingsErrorSummary(ratingsStatus?.last_sync);
                          const imdbCount = ratingsStatus?.stats?.imdb ?? result?.imdb_matched ?? 0;
                          return (
                            <>
                              <p className="tabular-nums text-ink">
                                {workedWhen ? `Last worked: ${workedWhen}` : 'Hasn’t updated yet'}
                                {imdbCount > 0 ? ` · ${imdbCount} IMDb titles matched` : ''}
                                {result?.mdblist_fetched ? ` · ${result.mdblist_fetched} MDBList refreshed` : ''}
                              </p>
                              {failed && (
                                <p className="text-danger">
                                  Latest try failed{errText ? `: ${errText}` : '.'}
                                </p>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}

                    {task.id === 'optimize_db' && (
                      <p className="text-[13px] text-ink-secondary">
                        Updates search indexes and tidies the database file in the background without interrupting
                        playback.
                      </p>
                    )}

                    {task.id === 'backup' && (
                      <form
                        onSubmit={(e) => void handleSaveTaskNumber('backup', e)}
                        noValidate
                        className="flex flex-wrap items-center gap-3"
                      >
                        <label htmlFor="maint-backup-retention" className="text-[13px] text-ink-secondary">
                          Keep the newest
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            id="maint-backup-retention"
                            type="number"
                            min={1}
                            max={90}
                            step={1}
                            inputMode="numeric"
                            value={backupRetentionInput}
                            onChange={(e) => {
                              setBackupRetentionInput(e.target.value);
                              setTaskErr((prev) => ({ ...prev, backup: '' }));
                            }}
                            className="w-20 rounded-xl bg-surface border border-tone/12 h-10 px-3 text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          />
                          <span className="text-[13px] text-ink-secondary">backups</span>
                          <button
                            type="submit"
                            disabled={savingTask === 'backup'}
                            className="h-10 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-medium text-ink cursor-pointer disabled:opacity-50"
                          >
                            {savingTask === 'backup' ? 'Saving…' : taskSaved === 'backup' ? 'Saved' : 'Save'}
                          </button>
                        </div>
                        <span className="text-xs text-ink-secondary">
                          Older scheduled backups are removed automatically. Download or restore copies below.
                        </span>
                      </form>
                    )}

                    {errMsg && <p className="text-xs text-danger">{errMsg}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Database Backups & Restore Card */}
      <div className={`${PANEL} p-5 sm:p-6 space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-xl">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Database backups</h2>
              {backups && backups.total_bytes > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-canvas border border-tone/12 text-xs font-medium text-ink-secondary tabular-nums">
                  {backups.backups.length} {backups.backups.length === 1 ? 'file' : 'files'} ·{' '}
                  {formatBytes(backups.total_bytes)}
                </span>
              )}
            </div>
            <p className="text-sm text-ink-secondary">
              Download a safe copy of your database, or upload a backup to restore on the next server restart.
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
              className={TONAL_PILL}
            >
              {uploadingRestore ? (
                <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {uploadingRestore ? 'Checking…' : 'Upload backup…'}
            </button>
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => void handleCreateBackup()}
              className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent text-sm font-semibold h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              {backupBusy ? (
                <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" />
              ) : (
                <DatabaseBackup className="w-3.5 h-3.5" aria-hidden="true" />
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

        {!backups || backups.backups.length === 0 ? (
          <div className="rounded-2xl bg-canvas border border-tone/[0.06] px-4 py-6 text-center text-sm text-ink-secondary">
            No backups yet. Select <span className="text-ink font-medium">Back up now</span> or keep automatic database
            backups turned on above.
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
                <div key={b.name} className="bg-canvas/60 px-4 py-3 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-sm font-medium text-ink truncate">{b.name}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                            isPreRestore ? 'bg-warning/15 text-warning' : 'bg-tone/10 text-ink-secondary'
                          }`}
                        >
                          {isPreRestore ? 'Safety copy' : 'Backup'}
                        </span>
                      </div>
                      <div className="text-[13px] text-ink-secondary mt-0.5 tabular-nums">
                        {formatTimestamp(b.created_at)} · {formatBytes(b.size_bytes)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <a href={api.adminBackupDownloadUrl(b.name)} download={b.name} className={TONAL_PILL}>
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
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
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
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
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Delete
                      </button>
                    </div>
                  </div>

                  {confirmingRestore && (
                    <div className="rounded-2xl bg-warning/10 border border-warning/30 px-3.5 py-2.5 text-[13px] text-warning flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <span>
                        This backup will replace your current database the next time Lune restarts. A safety copy of
                        your current database is saved automatically first.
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
                          className="inline-flex items-center gap-1 rounded-full bg-warning/20 hover:bg-warning/30 disabled:opacity-50 text-warning text-sm font-semibold h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {busyRestore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Stage restore
                        </button>
                      </div>
                    </div>
                  )}

                  {confirmingDelete && (
                    <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-[13px] text-danger flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <span>
                        Permanently delete <span className="font-mono">{b.name}</span>? This cannot be undone.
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
                          className="inline-flex items-center gap-1 rounded-full bg-danger/20 hover:bg-danger/30 disabled:opacity-50 text-danger text-sm font-semibold h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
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
