import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Edit3,
  Loader2,
  Mail,
  MessageSquare,
  Plus,
  Send,
  Smartphone,
  Sparkles,
  Trash2,
  Webhook,
} from 'lucide-react';
import {
  api,
  ApiError,
  type NotificationChannel,
  type NotificationChannelConfig,
  type NotificationEventDefinition,
  type NotificationProvider,
  type NotificationTestResult,
} from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { TechnicalDetails } from '../TechnicalDetails';
import { ConfirmDialog } from '../ConfirmDialog';
import { Switch } from '../Switch';
import { FormDialog } from './FormDialog';
import { LearnMore } from './LearnMore';
import { PANEL } from './ui';

const PROVIDER_META: Record<
  NotificationProvider,
  { label: string; description: string; icon: typeof Bell }
> = {
  discord: {
    label: 'Discord',
    description: 'Posts in one of your Discord channels.',
    icon: MessageSquare,
  },
  ntfy: {
    label: 'ntfy',
    description: 'Alerts on your phone or computer, through ntfy.sh or your own ntfy server.',
    icon: Bell,
  },
  pushover: {
    label: 'Pushover',
    description: 'Alerts on your phone or computer, through the Pushover app.',
    icon: Smartphone,
  },
  smtp: {
    label: 'Email',
    description: 'Sends an email through your own mail server.',
    icon: Mail,
  },
  webhook: {
    label: 'Webhook',
    description: 'Sends the details to a web address, for your own tools. You can sign them with a secret.',
    icon: Webhook,
  },
};

/** The server's events in plain words. One it adds later keeps the server's own. */
const EVENT_TEXT: Record<string, { label: string; description: string }> = {
  'request.submitted': { label: 'Someone asks for a title', description: 'A film or show is waiting for a decision.' },
  'request.approved': { label: 'A request is approved', description: 'By an admin, or automatically.' },
  'request.declined': { label: 'A request is declined', description: 'An admin said no.' },
  'request.available': { label: 'A requested title is ready', description: 'It’s in the library and can be watched.' },
  'media.added': { label: 'New titles are added', description: 'A scan found new films or episodes.' },
  'scan.error': { label: 'A scan has problems', description: 'Some files or folders couldn’t be read.' },
  'security.ip_banned': { label: 'An IP address is blocked', description: 'By Lune, after too many failed tries, or by an admin.' },
  'security.airlock_device': { label: 'A new device asks to connect', description: 'Airlock let it in, is waiting for you, or kept it out.' },
};

function inPlainWords(ev: NotificationEventDefinition): NotificationEventDefinition {
  return { ...ev, ...EVENT_TEXT[ev.type] };
}

const PROVIDERS: NotificationProvider[] = ['discord', 'ntfy', 'pushover', 'smtp', 'webhook'];

interface HeaderRow {
  key: string;
  value: string;
}

interface EditorState {
  id: string | null;
  name: string;
  provider: NotificationProvider;
  enabled: boolean;
  events: string[];
  config: NotificationChannelConfig;
  headerRows: HeaderRow[];
}

function defaultEditorState(availableEvents: NotificationEventDefinition[]): EditorState {
  const defaultEvents = availableEvents.map((e) => e.type);
  return {
    id: null,
    name: '',
    provider: 'discord',
    enabled: true,
    events: defaultEvents.length > 0 ? defaultEvents : ['request.submitted', 'request.approved', 'request.available', 'media.added'],
    config: {
      server_url: 'https://ntfy.sh',
      port: 587,
      tls_mode: 'starttls',
    },
    headerRows: [],
  };
}

function editorFromChannel(ch: NotificationChannel): EditorState {
  const headers = ch.config.headers ?? {};
  const headerRows = Object.entries(headers).map(([key, value]) => ({ key, value }));
  return {
    id: ch.id,
    name: ch.name,
    provider: ch.provider,
    enabled: ch.enabled,
    events: [...ch.events],
    config: { ...ch.config },
    headerRows,
  };
}

function generateWebhookSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `whsec_${hex}`;
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return d.toLocaleDateString();
}

export function ConsoleNotifications() {
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [availableEvents, setAvailableEvents] = useState<NotificationEventDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorSnapshot, setEditorSnapshot] = useState('');
  const [saving, setSaving] = useState(false);
  const [nameErr, setNameErr] = useState('');
  const [formErr, setFormErr] = useState('');

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, NotificationTestResult>>({});
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<NotificationChannel | null>(null);
  const [deleteErr, setDeleteErr] = useState('');

  /** The button that opened the editor, which gets the focus back. */
  const editorTriggerRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  async function loadChannels() {
    setErr('');
    try {
      const res = await api.adminListNotificationChannels();
      setChannels(res.channels ?? []);
      setAvailableEvents((res.available_events ?? []).map(inPlainWords));
    } catch (error) {
      setErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t load notification channels.')
          : 'Couldn’t load notification channels.',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadChannels();
  }, []);

  function openNewChannel(trigger: HTMLButtonElement) {
    editorTriggerRef.current = trigger;
    setFormErr('');
    setNameErr('');
    const next = defaultEditorState(availableEvents);
    setEditor(next);
    setEditorSnapshot(JSON.stringify(next));
  }

  function openEditChannel(ch: NotificationChannel, trigger: HTMLButtonElement) {
    editorTriggerRef.current = trigger;
    setFormErr('');
    setNameErr('');
    const next = editorFromChannel(ch);
    setEditor(next);
    setEditorSnapshot(JSON.stringify(next));
  }

  function closeEditor() {
    setEditor(null);
    setEditorSnapshot('');
    setNameErr('');
    setFormErr('');
  }

  function updateEditorConfig(patch: Partial<NotificationChannelConfig>) {
    setEditor((prev) => (prev ? { ...prev, config: { ...prev.config, ...patch } } : prev));
  }

  function toggleEvent(evType: string) {
    setEditor((prev) => {
      if (!prev) return prev;
      const exists = prev.events.includes(evType);
      return {
        ...prev,
        events: exists ? prev.events.filter((e) => e !== evType) : [...prev.events, evType],
      };
    });
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!editor || saving) return;
    setFormErr('');
    setNameErr('');

    if (!editor.name.trim()) {
      setNameErr('Enter a name for this channel.');
      return;
    }

    const cfg: NotificationChannelConfig = { ...editor.config };
    if (editor.provider === 'webhook') {
      const headers: Record<string, string> = {};
      for (const row of editor.headerRows) {
        const k = row.key.trim();
        const v = row.value.trim();
        if (k) headers[k] = v;
      }
      cfg.headers = Object.keys(headers).length > 0 ? headers : undefined;
    }

    setSaving(true);
    try {
      if (editor.id) {
        await api.adminUpdateNotificationChannel(editor.id, {
          name: editor.name.trim(),
          enabled: editor.enabled,
          events: editor.events,
          config: cfg,
        });
      } else {
        await api.adminCreateNotificationChannel({
          name: editor.name.trim(),
          provider: editor.provider,
          enabled: editor.enabled,
          events: editor.events,
          config: cfg,
        });
      }
      closeEditor();
      await loadChannels();
    } catch (error) {
      setFormErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t save that notification channel.')
          : 'Couldn’t save that notification channel.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleEnabled(ch: NotificationChannel) {
    if (togglingId) return;
    setTogglingId(ch.id);
    setErr('');
    try {
      const updated = await api.adminUpdateNotificationChannel(ch.id, { enabled: !ch.enabled });
      setChannels((prev) => prev.map((c) => (c.id === ch.id ? updated : c)));
    } catch (error) {
      setErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t update that channel.')
          : 'Couldn’t update that channel.',
      );
    } finally {
      setTogglingId(null);
    }
  }

  async function handleTest(ch: NotificationChannel) {
    if (testingId) return;
    setTestingId(ch.id);
    setErr('');
    try {
      const res = await api.adminTestNotificationChannel(ch.id);
      setTestResults((prev) => ({ ...prev, [ch.id]: res }));
      await loadChannels();
    } catch (error) {
      setTestResults((prev) => ({
        ...prev,
        [ch.id]: {
          ok: false,
          latency_ms: 0,
          error:
            error instanceof ApiError
              ? formatServerError(error.message, '')
              : '',
        },
      }));
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete(ch: NotificationChannel) {
    if (deletingId) return;
    setDeletingId(ch.id);
    setDeleteErr('');
    try {
      await api.adminDeleteNotificationChannel(ch.id);
      if (editor?.id === ch.id) closeEditor();
      setConfirmDelete(null);
      await loadChannels();
    } catch (error) {
      setDeleteErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t remove that channel.')
          : 'Couldn’t remove that channel.',
      );
    } finally {
      setDeletingId(null);
    }
  }

  const eventLabelMap = new Map(availableEvents.map((e) => [e.type, e.label]));
  const groupedEvents: { category: string; title: string; items: NotificationEventDefinition[] }[] = [
    {
      category: 'requests',
      title: 'Requests',
      items: availableEvents.filter((e) => e.category === 'requests'),
    },
    {
      category: 'library',
      title: 'Library',
      items: availableEvents.filter((e) => e.category === 'library'),
    },
    {
      category: 'security',
      title: 'Security',
      items: availableEvents.filter((e) => e.category === 'security'),
    },
  ].filter((g) => g.items.length > 0);

  const editorDirty = Boolean(editor && JSON.stringify(editor) !== editorSnapshot);

  return (
    <div className={`${PANEL} p-5 sm:p-6 space-y-5`}>
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Notification channels</h2>
          <p className="text-sm text-ink-secondary mt-0.5">
            Send alerts when someone requests a title, new media arrives, or a scan has a problem.
          </p>
          <LearnMore>
            <p>
              Works with Discord, ntfy, Pushover, email (SMTP), or a signed webhook. Also covers security alerts
              when EdgeGuard blocks an IP address.
            </p>
          </LearnMore>
        </div>

        <button
          type="button"
          onClick={(e) => openNewChannel(e.currentTarget)}
          className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-4 transition-colors cursor-pointer self-start sm:self-auto shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          Add channel
        </button>
      </div>

      {err && (
        <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{err}</span>
        </div>
      )}

      {/* Existing channels first */}
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-ink-secondary py-6">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          Loading notification channels…
        </div>
      ) : channels.length === 0 ? (
        <p className="text-sm text-ink-secondary border-t border-tone/[0.08] pt-4">
          No notification channels yet. Add one to hear about requests, new media, or scan problems.
        </p>
      ) : (
        <div className="divide-y divide-tone/[0.08] border-t border-tone/[0.08]">
          {channels.map((ch) => {
            const meta = PROVIDER_META[ch.provider] ?? PROVIDER_META.webhook;
            const Icon = meta.icon;
            const testRes = testResults[ch.id];
            const isTesting = testingId === ch.id;
            return (
              <div key={ch.id} className="py-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div className="min-w-0 flex items-start gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-elevated border border-tone/[0.08] flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4 text-ink" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-semibold text-ink truncate">{ch.name}</span>
                        <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-tone/[0.08] text-ink-secondary">
                          {meta.label}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                            ch.enabled
                              ? 'bg-healthy/15 text-healthy'
                              : 'bg-tone/10 text-ink-secondary'
                          }`}
                        >
                          {ch.enabled ? 'Enabled' : 'Paused'}
                        </span>
                      </div>
                      <div className="text-[13px] text-ink-secondary mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        {ch.provider === 'discord' && ch.config.webhook_url_hint && (
                          <span className="font-mono text-xs">{ch.config.webhook_url_hint}</span>
                        )}
                        {ch.provider === 'ntfy' && ch.config.topic && (
                          <span className="font-mono text-xs">
                            {(ch.config.server_url || 'https://ntfy.sh')}/{ch.config.topic}
                          </span>
                        )}
                        {ch.provider === 'smtp' && ch.config.host && (
                          <span className="font-mono text-xs">
                            {ch.config.host}:{ch.config.port || 587} → {ch.config.to}
                          </span>
                        )}
                        {ch.provider === 'webhook' && ch.config.url && (
                          <span className="font-mono text-xs truncate max-w-sm">
                            {ch.config.url}
                            {ch.config.has_secret ? ' (HMAC-SHA256)' : ''}
                          </span>
                        )}
                        <span>
                          Last sent: {formatRelativeTime(ch.last_sent_at)}
                          {ch.last_event ? ` (${eventLabelMap.get(ch.last_event) ?? ch.last_event})` : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isTesting}
                      onClick={() => void handleTest(ch)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] h-11 px-4 text-sm font-medium text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      {isTesting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      Test
                    </button>
                    <button
                      type="button"
                      disabled={togglingId === ch.id}
                      onClick={() => void handleToggleEnabled(ch)}
                      className="inline-flex items-center rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] h-11 px-4 text-sm font-medium text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      {ch.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => openEditChannel(ch, e.currentTarget)}
                      className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] h-11 px-4 text-sm font-medium text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === ch.id}
                      onClick={() => {
                        setDeleteErr('');
                        setConfirmDelete(ch);
                      }}
                      className="inline-flex items-center justify-center rounded-full bg-tone/[0.08] hover:bg-danger/15 h-11 w-11 text-ink-secondary hover:text-danger transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      aria-label={`Remove ${ch.name}`}
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Subscribed event pills */}
                <div className="flex flex-wrap gap-1.5">
                  {ch.events.length === 0 ? (
                    <span className="text-xs text-ink-secondary">No events selected</span>
                  ) : (
                    ch.events.map((ev) => (
                      <span
                        key={ev}
                        className="px-2 py-0.5 rounded-md bg-canvas border border-tone/[0.08] text-xs text-ink-secondary"
                      >
                        {eventLabelMap.get(ev) ?? ev}
                      </span>
                    ))
                  )}
                </div>

                {/* Inline test result or persisted last error */}
                {testRes && (
                  <div
                    role="status"
                    className={`rounded-2xl px-3.5 py-2.5 text-xs flex items-center gap-2 ${
                      testRes.ok
                        ? 'bg-healthy/10 border border-healthy/30 text-healthy'
                        : 'bg-danger/10 border border-danger/30 text-danger'
                    }`}
                  >
                    {testRes.ok ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          Test message delivered in {testRes.latency_ms}ms
                          {testRes.status_code ? ` (HTTP ${testRes.status_code})` : ''}.
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          The test message couldn’t be sent.
                          <TechnicalDetails text={testRes.error} />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {!testRes && ch.last_error && (
                  <div className="rounded-2xl bg-warning/10 border border-warning/30 px-3 py-2 text-xs text-warning flex items-center gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      The last alert couldn’t be sent.
                      <TechnicalDetails text={ch.last_error} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Channel Modal */}
      <FormDialog
        open={Boolean(editor)}
        title={editor?.id ? 'Edit notification channel' : 'Add notification channel'}
        description={
          editor
            ? PROVIDER_META[editor.provider].description
            : 'Choose a service and pick which events send alerts.'
        }
        dirty={editorDirty}
        busy={saving}
        maxWidthClass="max-w-2xl"
        initialFocusRef={nameInputRef}
        returnFocusRef={editorTriggerRef}
        onClose={closeEditor}
        onDiscard={closeEditor}
      >
        {({ requestClose }) =>
          editor && (
            <form onSubmit={handleSave} noValidate className="space-y-5">
              {/* Provider selector (locked when editing an existing channel) */}
              {!editor.id && (
                <div className="space-y-2">
                  <div className="text-[13px] font-medium text-ink">Service</div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {PROVIDERS.map((p) => {
                      const meta = PROVIDER_META[p];
                      const Icon = meta.icon;
                      const active = editor.provider === p;
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() =>
                            setEditor((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    provider: p,
                                    config:
                                      p === 'ntfy'
                                        ? { server_url: 'https://ntfy.sh' }
                                        : p === 'smtp'
                                          ? { port: 587, tls_mode: 'starttls' }
                                          : {},
                                    headerRows: [],
                                  }
                                : prev,
                            )
                          }
                          className={`flex items-center gap-2 rounded-2xl border px-3 py-2.5 text-left text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                            active
                              ? 'bg-elevated border-tone/40 text-ink'
                              : 'bg-canvas border-tone/[0.08] text-ink-secondary hover:text-ink hover:border-tone/20'
                          }`}
                        >
                          <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="truncate">{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Common fields */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-8 space-y-1.5">
                  <label htmlFor="notif-channel-name" className="block text-[13px] font-medium text-ink">
                    Channel name
                  </label>
                  <input
                    ref={nameInputRef}
                    id="notif-channel-name"
                    type="text"
                    required
                    maxLength={80}
                    aria-invalid={Boolean(nameErr)}
                    aria-describedby={nameErr ? 'notif-channel-name-err' : undefined}
                    placeholder={`e.g. ${PROVIDER_META[editor.provider].label} alerts`}
                    value={editor.name}
                    onChange={(e) => {
                      setEditor((prev) => (prev ? { ...prev, name: e.target.value } : prev));
                      if (nameErr) setNameErr('');
                    }}
                    className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                  {nameErr && (
                    <p id="notif-channel-name-err" className="text-xs text-danger">
                      {nameErr}
                    </p>
                  )}
                </div>
                <div className="sm:col-span-4 flex items-end pb-1">
                  <div className="flex items-center justify-between gap-4 w-full text-sm">
                    <span className="text-ink font-medium">Enabled</span>
                    <Switch
                      checked={editor.enabled}
                      onChange={(v) => setEditor((prev) => (prev ? { ...prev, enabled: v } : prev))}
                      label="Enabled"
                    />
                  </div>
                </div>
              </div>

          {/* Provider-specific fields */}
          {editor.provider === 'discord' && (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <label className="sm:col-span-12 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">
                  Discord Webhook URL {editor.config.has_webhook_url && '(saved — leave blank to keep)'}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  required={!editor.config.has_webhook_url}
                  placeholder={
                    editor.config.webhook_url_hint
                      ? `Saved: ${editor.config.webhook_url_hint}`
                      : 'https://discord.com/api/webhooks/...'
                  }
                  value={editor.config.webhook_url ?? ''}
                  onChange={(e) => updateEditorConfig({ webhook_url: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Bot username (optional)</span>
                <input
                  type="text"
                  placeholder="Lune"
                  value={editor.config.username ?? ''}
                  onChange={(e) => updateEditorConfig({ username: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Avatar URL (optional)</span>
                <input
                  type="url"
                  placeholder="https://..."
                  value={editor.config.avatar_url ?? ''}
                  onChange={(e) => updateEditorConfig({ avatar_url: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
            </div>
          )}

          {editor.provider === 'ntfy' && (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <label className="sm:col-span-7 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Server URL</span>
                <input
                  type="url"
                  required
                  placeholder="https://ntfy.sh"
                  value={editor.config.server_url ?? 'https://ntfy.sh'}
                  onChange={(e) => updateEditorConfig({ server_url: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-5 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Topic</span>
                <input
                  type="text"
                  required
                  placeholder="lune-media-alerts"
                  value={editor.config.topic ?? ''}
                  onChange={(e) => updateEditorConfig({ topic: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">
                  Access Token (optional{editor.config.has_token ? ' — saved' : ''})
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={editor.config.has_token ? '•••••••• (unchanged)' : 'tk_...'}
                  value={editor.config.token ?? ''}
                  onChange={(e) => updateEditorConfig({ token: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-3 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Priority (1–5)</span>
                <select
                  value={editor.config.priority ?? ''}
                  onChange={(e) =>
                    updateEditorConfig({
                      priority: e.target.value ? Number(e.target.value) : undefined,
                    })
                  }
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <option value="">Auto (3 / 4 alerts)</option>
                  <option value="1">1 — Min</option>
                  <option value="2">2 — Low</option>
                  <option value="3">3 — Default</option>
                  <option value="4">4 — High</option>
                  <option value="5">5 — Urgent</option>
                </select>
              </label>
              <label className="sm:col-span-3 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Tags (optional)</span>
                <input
                  type="text"
                  placeholder="clapper,bell"
                  value={editor.config.tags ?? ''}
                  onChange={(e) => updateEditorConfig({ tags: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Basic auth username (optional)</span>
                <input
                  type="text"
                  value={editor.config.username ?? ''}
                  onChange={(e) => updateEditorConfig({ username: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">
                  Basic Auth Password (optional{editor.config.has_password ? ' — saved' : ''})
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={editor.config.has_password ? '•••••••• (unchanged)' : ''}
                  value={editor.config.password ?? ''}
                  onChange={(e) => updateEditorConfig({ password: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
            </div>
          )}

          {editor.provider === 'pushover' && (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">
                  Application API Token{editor.config.has_api_token ? ' (saved)' : ''}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  required={!editor.config.has_api_token}
                  placeholder={editor.config.has_api_token ? '•••••••• (unchanged)' : 'Pushover app token'}
                  value={editor.config.api_token ?? ''}
                  onChange={(e) => updateEditorConfig({ api_token: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">
                  User / Group Key{editor.config.has_user_key ? ' (saved)' : ''}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  required={!editor.config.has_user_key}
                  placeholder={editor.config.has_user_key ? '•••••••• (unchanged)' : 'Pushover user key'}
                  value={editor.config.user_key ?? ''}
                  onChange={(e) => updateEditorConfig({ user_key: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-4 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Device (optional)</span>
                <input
                  type="text"
                  placeholder="All devices"
                  value={editor.config.device ?? ''}
                  onChange={(e) => updateEditorConfig({ device: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-4 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Priority</span>
                <select
                  value={editor.config.priority ?? 0}
                  onChange={(e) => updateEditorConfig({ priority: Number(e.target.value) })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <option value={-2}>-2 — Lowest</option>
                  <option value={-1}>-1 — Low (Quiet)</option>
                  <option value={0}>0 — Normal</option>
                  <option value={1}>1 — High</option>
                </select>
              </label>
              <label className="sm:col-span-4 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Sound (optional)</span>
                <input
                  type="text"
                  placeholder="pushover"
                  value={editor.config.sound ?? ''}
                  onChange={(e) => updateEditorConfig({ sound: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
            </div>
          )}

          {editor.provider === 'smtp' && (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">SMTP host</span>
                <input
                  type="text"
                  required
                  placeholder="smtp.example.com"
                  value={editor.config.host ?? ''}
                  onChange={(e) => updateEditorConfig({ host: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-3 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Port</span>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={editor.config.port ?? 587}
                  onChange={(e) => updateEditorConfig({ port: Number(e.target.value) || 587 })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-3 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Encryption</span>
                <select
                  value={editor.config.tls_mode ?? 'starttls'}
                  onChange={(e) =>
                    updateEditorConfig({ tls_mode: e.target.value as 'starttls' | 'tls' | 'none' })
                  }
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  <option value="starttls">STARTTLS (587)</option>
                  <option value="tls">Implicit TLS (465)</option>
                  <option value="none">None (LAN relay)</option>
                </select>
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">Username (optional)</span>
                <input
                  type="text"
                  value={editor.config.username ?? ''}
                  onChange={(e) => updateEditorConfig({ username: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">
                  Password (optional{editor.config.has_password ? ' — saved' : ''})
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={editor.config.has_password ? '•••••••• (unchanged)' : ''}
                  value={editor.config.password ?? ''}
                  onChange={(e) => updateEditorConfig({ password: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">From email</span>
                <input
                  type="email"
                  required
                  placeholder="lune@example.com"
                  value={editor.config.from ?? ''}
                  onChange={(e) => updateEditorConfig({ from: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <label className="sm:col-span-6 space-y-1">
                <span className="text-xs font-medium text-ink-secondary">To recipients (comma-separated)</span>
                <input
                  type="text"
                  required
                  placeholder="admin@example.com, family@example.com"
                  value={editor.config.to ?? ''}
                  onChange={(e) => updateEditorConfig({ to: e.target.value })}
                  className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </label>
              <div className="sm:col-span-12">
                <div className="flex items-start justify-between gap-6 text-sm">
                  <div className="min-w-0">
                    Allow self-signed TLS certificates (for internal LAN mail servers)
                  </div>
                  <Switch checked={Boolean(editor.config.skip_tls_verify)} onChange={(v) => updateEditorConfig({ skip_tls_verify: v })} label="Allow self-signed TLS certificates (for internal LAN mail servers)" />
                </div>
              </div>
            </div>
          )}

          {editor.provider === 'webhook' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <label className="sm:col-span-12 space-y-1">
                  <span className="text-xs font-medium text-ink-secondary">Target URL</span>
                  <input
                    type="url"
                    required
                    placeholder="https://example.com/webhooks/lune"
                    value={editor.config.url ?? ''}
                    onChange={(e) => updateEditorConfig({ url: e.target.value })}
                    className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                </label>
                <div className="sm:col-span-12 space-y-1">
                  <span className="text-xs font-medium text-ink-secondary">
                    Signing secret, HMAC-SHA256 (optional{editor.config.has_secret ? ', saved' : ''})
                  </span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      autoComplete="off"
                      placeholder={
                        editor.config.has_secret
                          ? '•••••••• (leave blank to keep existing secret)'
                          : 'Signs X-Lune-Signature-256 = sha256=HMAC(secret, timestamp + "." + body)'
                      }
                      value={editor.config.secret ?? ''}
                      onChange={(e) => updateEditorConfig({ secret: e.target.value })}
                      className="flex-1 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 font-mono text-xs text-ink placeholder:text-ink-secondary placeholder:font-sans focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <button
                      type="button"
                      onClick={() => updateEditorConfig({ secret: generateWebhookSecret() })}
                      className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] px-4 h-11 text-sm font-medium text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      Generate
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-ink-secondary">Custom headers (optional)</span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditor((prev) =>
                        prev ? { ...prev, headerRows: [...prev.headerRows, { key: '', value: '' }] } : prev,
                      )
                    }
                    className="text-xs font-medium text-accent hover:underline cursor-pointer"
                  >
                    + Add header
                  </button>
                </div>
                {editor.headerRows.map((row, idx) => (
                  <div key={idx} className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Header-name"
                      value={row.key}
                      onChange={(e) =>
                        setEditor((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.headerRows];
                          next[idx] = { ...next[idx], key: e.target.value };
                          return { ...prev, headerRows: next };
                        })
                      }
                      className="w-1/3 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <input
                      type="text"
                      placeholder="Value"
                      value={row.value}
                      onChange={(e) =>
                        setEditor((prev) => {
                          if (!prev) return prev;
                          const next = [...prev.headerRows];
                          next[idx] = { ...next[idx], value: e.target.value };
                          return { ...prev, headerRows: next };
                        })
                      }
                      className="flex-1 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setEditor((prev) =>
                          prev
                            ? { ...prev, headerRows: prev.headerRows.filter((_, i) => i !== idx) }
                            : prev,
                        )
                      }
                      className="grid place-items-center w-11 h-11 shrink-0 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      aria-label="Remove header"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Event Triggers */}
          <div className="space-y-3">
            <div className="text-xs font-medium text-ink-secondary">
              Tell me when
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {groupedEvents.map((group) => (
                <div
                  key={group.category}
                  className="rounded-2xl bg-surface/80 border border-tone/[0.08] p-3 space-y-2.5"
                >
                  <div className="text-xs font-semibold text-ink">{group.title}</div>
                  {group.items.map((ev) => (
                    <label
                      key={ev.type}
                      className="flex items-start gap-2.5 text-sm text-ink cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={editor.events.includes(ev.type)}
                        onChange={() => toggleEvent(ev.type)}
                        className="mt-1 accent-accent"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium text-ink leading-tight">{ev.label}</span>
                        <span className="block text-xs text-ink-secondary mt-0.5">{ev.description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </div>

              {formErr && (
                <div role="alert" className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                  {formErr}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-tone/[0.08]">
                <button
                  type="button"
                  disabled={saving}
                  onClick={requestClose}
                  className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />}
                  {editor.id ? 'Save changes' : 'Create channel'}
                </button>
              </div>
            </form>
          )
        }
      </FormDialog>

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={confirmDelete ? `Remove “${confirmDelete.name}”?` : 'Remove channel?'}
        description="Lune will stop sending alerts to this channel."
        tone="danger"
        confirmLabel="Remove channel"
        cancelLabel="Cancel"
        busy={Boolean(deletingId)}
        error={deleteErr}
        onConfirm={() => {
          if (confirmDelete) void handleDelete(confirmDelete);
        }}
        onClose={() => {
          if (!deletingId) {
            setDeleteErr('');
            setConfirmDelete(null);
          }
        }}
      />
    </div>
  );
}
