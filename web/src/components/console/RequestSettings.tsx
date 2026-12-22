import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CircleCheck, Loader2, PlugZap, XCircle } from 'lucide-react';
import { api, formatBytes, type ArrInstanceConfig, type ArrTestResponse, type RequestsConfig } from '../../lib/api';
import { guardLeave } from '../../lib/leaveGuard';
import { animeSummary, connectionSummary, failureReason, needsApiKey, type ArrSlot } from '../../lib/requestStatus';
import { ConfirmDialog } from '../ConfirmDialog';
import { LoadError } from '../library/GridPage';
import { PRIMARY_BUTTON, TEXT_BUTTON, TONAL_BUTTON } from '../requests/parts';
import { requestErrorText } from '../requests/useRequests';
import { Switch } from '../Switch';
import { PANEL } from './ui';

type Service = 'radarr' | 'sonarr';
type Editing = Service | 'anime';
type Tests = Partial<Record<ArrSlot, ArrTestResponse>>;

const APP: Record<Service, string> = { radarr: 'Radarr', sonarr: 'Sonarr' };
const serviceOf = (slot: ArrSlot): Service => (slot.startsWith('radarr') ? 'radarr' : 'sonarr');
const SLOTS: ArrSlot[] = ['radarr', 'sonarr', 'radarr_anime', 'sonarr_anime'];

function normalizeSlot(slot: ArrInstanceConfig): ArrInstanceConfig {
  return {
    ...slot,
    url: slot.url ?? '',
    api_key: slot.api_key ?? '',
    root_folder: slot.root_folder ?? '',
    anime_root_folder: slot.anime_root_folder ?? '',
    anime_quality_profile_id: slot.anime_quality_profile_id ?? 0,
  };
}

function normalize(cfg: RequestsConfig): RequestsConfig {
  return {
    ...cfg,
    radarr: normalizeSlot(cfg.radarr),
    sonarr: normalizeSlot(cfg.sonarr),
    radarr_anime: normalizeSlot(cfg.radarr_anime),
    sonarr_anime: normalizeSlot(cfg.sonarr_anime),
  };
}

const DOT = { healthy: 'bg-healthy', warning: 'bg-warning', danger: 'bg-danger', idle: 'bg-tone/30' };

/** Request settings: one switch, and one line for each place approved requests go. */
export function RequestSettings({
  onOpenUsers,
  onEnabledChange,
}: {
  onOpenUsers: () => void;
  onEnabledChange?: (enabled: boolean) => void;
}) {
  const [config, setConfig] = useState<RequestsConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [tests, setTests] = useState<Tests>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const [dirty, setDirty] = useState(false);
  /** Where to go once the unsaved changes are let go: another line, or out. */
  const [asking, setAsking] = useState<{ next: Editing | null; leave?: () => void; stay?: () => void } | null>(null);
  const [switching, setSwitching] = useState<boolean | null>(null);
  const [switchError, setSwitchError] = useState('');
  const editButtons = useRef<Partial<Record<Editing, HTMLButtonElement | null>>>({});

  /** The newest check of each line: a server that takes long to fail may answer after a later one. */
  const checks = useRef<Partial<Record<ArrSlot, number>>>({});
  const check = useCallback((cfg: RequestsConfig, slots: ArrSlot[]) => {
    for (const slot of slots) {
      const inst = cfg[slot];
      const id = (checks.current[slot] ?? 0) + 1;
      checks.current[slot] = id;
      if (!inst.url.trim() || !inst.has_api_key) continue;
      api
        .adminTestArrConnection({ service: serviceOf(slot), slot, url: inst.url.trim(), api_key: '' })
        .catch((): ArrTestResponse => ({ ok: false }))
        .then((res) => {
          if (checks.current[slot] === id) setTests((prev) => ({ ...prev, [slot]: res }));
        });
    }
  }, []);

  const load = useCallback(() => {
    setFailed(false);
    api
      .adminGetRequestsConfig()
      .then((raw) => {
        const cfg = normalize(raw);
        setConfig(cfg);
        check(cfg, SLOTS);
      })
      .catch(() => setFailed(true));
  }, [check]);
  useEffect(load, [load]);

  /** Saves over the newest settings, so a change made elsewhere since isn't undone. */
  const save = useCallback(
    async (patch: Partial<RequestsConfig>) => {
      const latest = normalize(await api.adminGetRequestsConfig());
      const saved = normalize(await api.adminSaveRequestsConfig({ ...latest, ...patch }));
      setConfig(saved);
      return saved;
    },
    [],
  );

  const setEnabled = async (next: boolean) => {
    setSwitching(next);
    setSwitchError('');
    try {
      const saved = await save({ enabled: next });
      if (saved.enabled !== next) {
        setSwitchError(
          `This is fixed by LUNE_REQUESTS_ENABLED in the server’s settings, so it stays ${saved.enabled ? 'on' : 'off'}.`,
        );
      }
      onEnabledChange?.(saved.enabled);
    } catch (err) {
      setSwitchError(requestErrorText(err, 'That wasn’t saved. Check your connection and try again.'));
    } finally {
      setSwitching(null);
    }
  };

  const close = useCallback((next: Editing | null, from: Editing | null) => {
    setDirty(false);
    setEditing(next);
    if (!next && from) window.setTimeout(() => editButtons.current[from]?.focus(), 0);
  }, []);
  const goTo = (next: Editing | null) => {
    if (dirty) setAsking({ next });
    else close(next, editing);
  };

  // Every way off this page asks. Reloading or closing the tab gets the browser's own warning.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    const stopGuarding = guardLeave((leave, stay) => setAsking({ next: null, leave, stay }));
    return () => {
      window.removeEventListener('beforeunload', warn);
      stopGuarding();
      // Saved while the question was open: there is nothing left to ask about.
      setAsking(null);
    };
  }, [dirty]);

  if (failed) return <LoadError title="Request settings couldn’t be loaded" onRetry={load} />;
  if (!config) {
    return (
      <div aria-busy="true" aria-label="Loading request settings" className="space-y-5 motion-safe:animate-pulse">
        <div className={`${PANEL} h-[92px]`} />
        <div className={`${PANEL} h-[310px]`} />
      </div>
    );
  }

  const lines: { id: Editing; title: string; what: string; tone: keyof typeof DOT; text: string; action: string }[] = [
    ...(['radarr', 'sonarr'] as const).map((slot) => {
      const profile = tests[slot]?.quality_profiles?.find((p) => p.id === config[slot].quality_profile_id)?.name;
      return {
        id: slot,
        title: APP[slot],
        what: slot === 'radarr' ? 'Movies' : 'TV shows',
        action: config[slot].url ? 'Edit' : 'Connect',
        ...connectionSummary(config[slot], profile, tests[slot]?.ok),
      };
    }),
    { id: 'anime', title: 'Anime', what: 'Movies and series', action: 'Change', ...animeLine(config, tests) },
  ];

  return (
    <div className="space-y-5">
      <section className={`${PANEL} p-5 sm:p-6`}>
        <div className="flex items-center justify-between gap-6">
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Let people ask for films and shows</h2>
            <p className="mt-0.5 text-[13px] text-ink-secondary">
              Choose who can ask, and whose requests skip approval, under{' '}
              <button type="button" onClick={onOpenUsers} className={TEXT_BUTTON}>
                Users
              </button>
              .
            </p>
          </div>
          <Switch
            checked={switching ?? config.enabled}
            onChange={(next) => switching === null && void setEnabled(next)}
            label="Let people ask for films and shows"
          />
        </div>
        {switchError && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {switchError}
          </p>
        )}
        {config.tmdb_configured === false && (
          <p className="mt-4 rounded-2xl bg-warning/10 border border-warning/30 px-3.5 py-2.5 text-sm text-ink flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-warning" aria-hidden="true" />
            <span>
              There is nothing to browse yet, because this server isn’t connected to TMDB. Set{' '}
              <span className="font-mono text-[13px]">LUNE_TMDB_API_KEY</span> or{' '}
              <span className="font-mono text-[13px]">LUNE_TMDB_BASE_URL</span> on the server.
            </span>
          </p>
        )}
      </section>

      <section className={`${PANEL} px-5 sm:px-6 pt-5 pb-2`}>
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Where approved requests go</h2>
        <p className="mt-0.5 mb-2 text-[13px] text-ink-secondary">
          Without a connection, approved requests stay on the list for you to add yourself.
        </p>
        <ul className="divide-y divide-tone/[0.08] border-t border-tone/[0.08]">
          {lines.map((line) => {
            const open = editing === line.id;
            return (
              <li key={line.id} className="py-4">
                <div className="flex items-center gap-3.5">
                  <span aria-hidden="true" className={`w-2.5 h-2.5 shrink-0 rounded-full ${DOT[line.tone]}`} />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-[15px] font-semibold text-ink">
                      {line.title}
                      <span className="ml-2 text-[13px] font-normal text-ink-secondary">{line.what}</span>
                    </h3>
                    <p className="mt-0.5 text-[13px] text-ink-secondary break-words">{line.text}</p>
                  </div>
                  <button
                    ref={(el) => {
                      editButtons.current[line.id] = el;
                    }}
                    type="button"
                    aria-expanded={open}
                    onClick={() => goTo(open ? null : line.id)}
                    className={TONAL_BUTTON}
                  >
                    {open ? 'Close' : line.action}
                    <span className="sr-only"> {line.title}</span>
                  </button>
                </div>
                {open && line.id !== 'anime' && (
                  <ConnectionEditor
                    slot={line.id}
                    initial={config[line.id]}
                    test={tests[line.id]}
                    onDirty={setDirty}
                    onCancel={() => goTo(null)}
                    onSave={async (next) => {
                      const saved = await save({ [line.id]: next });
                      setTests(({ [line.id as ArrSlot]: _, ...rest }) => rest);
                      check(saved, [line.id as ArrSlot]);
                      close(null, line.id);
                    }}
                  />
                )}
                {open && line.id === 'anime' && (
                  <AnimeEditor
                    config={config}
                    tests={tests}
                    onDirty={setDirty}
                    onCancel={() => goTo(null)}
                    onSave={async (next) => {
                      const saved = await save(next);
                      check(saved, ['radarr_anime', 'sonarr_anime']);
                      close(null, 'anime');
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <ConfirmDialog
        open={asking !== null}
        title="Leave without saving?"
        description="Your changes to this connection will be lost."
        confirmLabel="Leave without saving"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => {
          const to = asking;
          setAsking(null);
          close(to?.next ?? null, editing);
          to?.leave?.();
        }}
        onClose={() => {
          setAsking(null);
          asking?.stay?.();
        }}
      />
    </div>
  );
}

/** Anime's line: where it goes, and a warning when its own Radarr or Sonarr has a problem. */
function animeLine(cfg: RequestsConfig, tests: Tests): { tone: keyof typeof DOT; text: string } {
  const text = animeSummary(cfg);
  const own = (['radarr_anime', 'sonarr_anime'] as const).filter((s) => cfg[s].enabled);
  for (const slot of own) {
    const state = connectionSummary(cfg[slot], undefined, tests[slot]?.ok);
    if (state.tone === 'danger') return { tone: 'danger', text: `The separate ${APP[serviceOf(slot)]} isn’t answering. ${text}` };
    if (state.tone === 'warning') return { tone: 'warning', text: `The separate ${APP[serviceOf(slot)]} isn’t fully set up. ${text}` };
  }
  return { tone: own.length > 0 && own.every((s) => tests[s]?.ok) ? 'healthy' : 'idle', text };
}

// ---------------------------------------------------------------- Forms

const INPUT =
  'w-full h-11 rounded-xl bg-canvas border border-tone/[0.12] px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-[13px] font-medium text-ink-secondary mb-1">
        {label}
      </label>
      {children(id)}
      {hint && <p className="mt-1 text-[13px] text-ink-secondary">{hint}</p>}
    </div>
  );
}

function CheckRow({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2.5 min-h-11 text-sm text-ink cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="w-4 h-4 accent-accent cursor-pointer" />
      {children}
    </label>
  );
}

function QualityField({
  label,
  value,
  onChange,
  test,
  same,
}: {
  label: string;
  value: number;
  onChange: (id: number) => void;
  test?: ArrTestResponse;
  /** The choice for "no quality of its own". */
  same?: string;
}) {
  const profiles = test?.quality_profiles ?? [];
  return (
    <Field label={label}>
      {(id) =>
        profiles.length > 0 ? (
          <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} className={INPUT}>
            <option value={0}>{same ?? 'Choose a quality…'}</option>
            {value > 0 && !profiles.some((p) => p.id === value) && <option value={value}>Number {value} (no longer there)</option>}
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={id}
            type="number"
            min={0}
            value={value || ''}
            onChange={(e) => onChange(Number(e.target.value) || 0)}
            placeholder={same ?? 'Test the connection to choose, or type its number'}
            className={`${INPUT} tabular-nums`}
          />
        )
      }
    </Field>
  );
}

function FolderField({
  label,
  value,
  onChange,
  test,
  same,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (path: string) => void;
  test?: ArrTestResponse;
  same?: string;
  placeholder: string;
}) {
  const folders = test?.root_folders ?? [];
  return (
    <Field label={label}>
      {(id) =>
        folders.length > 0 ? (
          <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={INPUT}>
            <option value="">{same ?? 'Choose a folder…'}</option>
            {value && !folders.some((f) => f.path === value) && <option value={value}>{value} (no longer there)</option>}
            {folders.map((f) => (
              <option key={f.path} value={f.path}>
                {f.path}
                {f.free_space ? ` (${formatBytes(f.free_space)} free)` : ''}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={id}
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={same ? `${same}, or a folder such as /anime` : placeholder}
            className={INPUT}
          />
        )
      }
    </Field>
  );
}

/** Address, key, test, then what to download and where: every setting one Radarr or Sonarr has. */
function ConnectionFields({
  slot,
  saved,
  draft,
  onChange,
  test,
  onTest,
}: {
  slot: ArrSlot;
  saved: ArrInstanceConfig;
  draft: ArrInstanceConfig;
  onChange: (patch: Partial<ArrInstanceConfig>) => void;
  test?: ArrTestResponse;
  onTest: (res: ArrTestResponse) => void;
}) {
  const service = serviceOf(slot);
  const app = APP[service];
  const [testing, setTesting] = useState(false);
  const keyNeeded = needsApiKey(saved, draft.url);
  // A result belongs to the address and key it was for, not to what has been typed since.
  const [tested, setTested] = useState({ url: saved.url, key: '' });
  const current = tested.url === draft.url && tested.key === draft.api_key;
  // A failed test (a mistyped key, say) keeps the qualities and folders already known.
  const lastGood = useRef<ArrTestResponse>(undefined);
  if (test?.ok) lastGood.current = test;
  const lists = lastGood.current;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const run = async () => {
    setTesting(true);
    setTested({ url: draft.url, key: draft.api_key });
    try {
      const res = await api.adminTestArrConnection({ service, slot, url: draft.url.trim(), api_key: draft.api_key.trim() });
      // Typed over while it was being tested: its folders and qualities aren't this server's.
      if (draftRef.current.url !== draft.url || draftRef.current.api_key !== draft.api_key) return;
      onTest(res);
      if (res.ok) {
        // A connection that works is meant to be used: turn it on, with the first choices filled in.
        onChange({
          enabled: true,
          ...(!draft.quality_profile_id && res.quality_profiles?.length ? { quality_profile_id: res.quality_profiles[0].id } : {}),
          ...(!draft.root_folder && res.root_folders?.length ? { root_folder: res.root_folders[0].path } : {}),
        });
      }
    } catch (err) {
      onTest({ ok: false, error: requestErrorText(err, 'The server couldn’t be reached.') });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <Field label="Address">
          {(id) => (
            <input
              id={id}
              type="url"
              value={draft.url}
              onChange={(e) => onChange({ url: e.target.value })}
              placeholder={service === 'radarr' ? 'http://radarr:7878' : 'http://sonarr:8989'}
              className={INPUT}
            />
          )}
        </Field>
        <Field label="API key" hint={saved.has_api_key && keyNeeded ? 'A new address needs its API key.' : undefined}>
          {(id) => (
            <input
              id={id}
              type="password"
              autoComplete="off"
              value={draft.api_key}
              onChange={(e) => onChange({ api_key: e.target.value })}
              placeholder={saved.has_api_key && !keyNeeded ? 'Saved. Leave empty to keep it.' : `From ${app}, under Settings, General`}
              className={INPUT}
            />
          )}
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          aria-disabled={testing || !draft.url.trim() || undefined}
          onClick={testing || !draft.url.trim() ? undefined : () => void run()}
          className={TONAL_BUTTON}
        >
          {testing ? (
            <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <PlugZap className="w-4 h-4" aria-hidden="true" />
          )}
          {testing ? 'Testing…' : 'Test connection'}
        </button>
        <div role="status" className="min-w-0 text-sm text-ink">
          {test && current && !testing && (
            <span className="flex items-start gap-2">
              {test.ok ? (
                <>
                  <CircleCheck className="w-4 h-4 mt-0.5 shrink-0 text-healthy" aria-hidden="true" />
                  Connected to {test.app_name || app} {test.version ?? ''}
                </>
              ) : (
                <>
                  <XCircle className="w-4 h-4 mt-0.5 shrink-0 text-danger" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    {failureReason(test.error, app).replace(/^Couldn’t be sent to .*/, `${app} couldn’t be used`)}.
                    {test.error && <span className="block text-[13px] text-ink-secondary">{test.error}</span>}
                  </span>
                </>
              )}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <QualityField label="Quality" value={draft.quality_profile_id} onChange={(v) => onChange({ quality_profile_id: v })} test={lists} />
        <FolderField
          label="Folder"
          value={draft.root_folder}
          onChange={(v) => onChange({ root_folder: v })}
          test={lists}
          placeholder={slot.endsWith('_anime') ? '/anime' : service === 'radarr' ? '/movies' : '/tv'}
        />
        {service === 'radarr' ? (
          <Field label="Download once it is">
            {(id) => (
              <select
                id={id}
                value={draft.minimum_availability || 'released'}
                onChange={(e) => onChange({ minimum_availability: e.target.value })}
                className={INPUT}
              >
                <option value="announced">Announced</option>
                <option value="inCinemas">In cinemas</option>
                <option value="released">Released</option>
              </select>
            )}
          </Field>
        ) : (
          <Field label="Series type">
            {(id) => (
              <select
                id={id}
                value={draft.series_type || (slot === 'sonarr_anime' ? 'anime' : 'standard')}
                onChange={(e) => onChange({ series_type: e.target.value })}
                className={INPUT}
              >
                <option value="standard">Standard</option>
                <option value="anime">Anime</option>
                <option value="daily">Daily</option>
              </select>
            )}
          </Field>
        )}
      </div>

      <div className="flex flex-wrap gap-x-6">
        <CheckRow checked={draft.search_on_add} onChange={(v) => onChange({ search_on_add: v })}>
          Look for a copy as soon as it’s added
        </CheckRow>
        {service === 'sonarr' && (
          <CheckRow checked={draft.season_folder ?? true} onChange={(v) => onChange({ season_folder: v })}>
            Keep each season in its own folder
          </CheckRow>
        )}
      </div>
    </div>
  );
}

function FormButtons({ saving, error, onCancel }: { saving: boolean; error: string; onCancel: () => void }) {
  return (
    <div className="mt-5">
      {error && (
        <p role="alert" className="mb-3 rounded-xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-ink">
          {error}
        </p>
      )}
      <div className="flex gap-2 sm:justify-end">
        <button type="button" onClick={saving ? undefined : onCancel} className={`${TONAL_BUTTON} flex-1 sm:flex-none`}>
          Cancel
        </button>
        <button type="submit" aria-disabled={saving || undefined} className={`${PRIMARY_BUTTON} flex-1 sm:flex-none`}>
          {saving && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

/** The server forgets the saved key when the address changes, so ask for it before saving. */
function missingKey(slot: ArrSlot, saved: ArrInstanceConfig, next: ArrInstanceConfig): string {
  if (next.api_key.trim() || !needsApiKey(saved, next.url)) return '';
  return `Enter the API key for ${APP[serviceOf(slot)]} at this address.`;
}

/** Runs a form's save once, keeping it open with the reason if it fails. */
function useSave(run: () => Promise<void>, check: () => string) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (saving) return;
    const missing = check();
    if (missing) {
      setError(missing);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await run();
    } catch (err) {
      setError(requestErrorText(err, 'That wasn’t saved. Check your connection and try again.'));
      setSaving(false);
    }
  };
  return { saving, error, submit };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function ConnectionEditor({
  slot,
  initial,
  test: knownTest,
  onDirty,
  onSave,
  onCancel,
}: {
  slot: Service;
  initial: ArrInstanceConfig;
  test?: ArrTestResponse;
  onDirty: (dirty: boolean) => void;
  onSave: (next: ArrInstanceConfig) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [test, setTest] = useState<ArrTestResponse>();
  const { saving, error, submit } = useSave(() => onSave(draft), () => missingKey(slot, initial, draft));
  useEffect(() => onDirty(!same(draft, initial)), [draft, initial, onDirty]);

  return (
    <form onSubmit={submit} className="mt-4 sm:ml-6">
      <ConnectionFields
        slot={slot}
        saved={initial}
        draft={draft}
        onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
        test={test ?? knownTest}
        onTest={setTest}
      />
      <div className="mt-2 pt-2 border-t border-tone/[0.08]">
        <div className="flex items-center justify-between gap-6 min-h-11">
          <span className="text-sm font-medium text-ink">Send approved requests to {APP[slot]}</span>
          <Switch
            checked={draft.enabled}
            onChange={(enabled) => setDraft((prev) => ({ ...prev, enabled }))}
            label={`Send approved requests to ${APP[slot]}`}
          />
        </div>
      </div>
      <FormButtons saving={saving} error={error} onCancel={onCancel} />
    </form>
  );
}

type AnimePlace = 'same' | 'own' | 'separate';

function animePlace(cfg: RequestsConfig, service: Service): AnimePlace {
  if (cfg[`${service}_anime`].enabled) return 'separate';
  return cfg[service].anime_quality_profile_id || cfg[service].anime_root_folder ? 'own' : 'same';
}

/** Where anime goes: with everything else, its own quality or folder, or its own Radarr or Sonarr. */
function AnimeEditor({
  config,
  tests,
  onDirty,
  onSave,
  onCancel,
}: {
  config: RequestsConfig;
  tests: Tests;
  onDirty: (dirty: boolean) => void;
  onSave: (next: Pick<RequestsConfig, ArrSlot>) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(config);
  const [places, setPlaces] = useState({ radarr: animePlace(config, 'radarr'), sonarr: animePlace(config, 'sonarr') });
  const [newTests, setNewTests] = useState<Tests>({});
  const known = { ...tests, ...newTests };

  // What each choice means in the saved settings: only the chosen one is left switched on.
  const result = (): Pick<RequestsConfig, ArrSlot> => {
    const out = { radarr: draft.radarr, sonarr: draft.sonarr, radarr_anime: draft.radarr_anime, sonarr_anime: draft.sonarr_anime };
    for (const service of ['radarr', 'sonarr'] as const) {
      if (places[service] === 'same') out[service] = { ...out[service], anime_quality_profile_id: 0, anime_root_folder: '' };
      out[`${service}_anime`] = { ...out[`${service}_anime`], enabled: places[service] === 'separate' };
    }
    return out;
  };
  const next = result();
  const changed = SLOTS.some((s) => !same(next[s], config[s]));
  useEffect(() => onDirty(changed), [changed, onDirty]);
  const { saving, error, submit } = useSave(
    () => onSave(next),
    () =>
      (places.radarr === 'separate' && missingKey('radarr_anime', config.radarr_anime, next.radarr_anime)) ||
      (places.sonarr === 'separate' && missingKey('sonarr_anime', config.sonarr_anime, next.sonarr_anime)) ||
      '',
  );
  const patch = (slot: ArrSlot, p: Partial<ArrInstanceConfig>) => setDraft((prev) => ({ ...prev, [slot]: { ...prev[slot], ...p } }));

  return (
    <form onSubmit={submit} className="mt-4 sm:ml-6 space-y-6">
      {(['radarr', 'sonarr'] as const).map((service) => {
        const app = APP[service];
        const noun = service === 'radarr' ? 'movies' : 'series';
        const place = places[service];
        const slot = `${service}_anime` as const;
        const choices: { id: AnimePlace; label: string }[] = [
          { id: 'same', label: `The same place as other ${noun}` },
          // Its own quality or folder needs a main connection to have them in.
          ...(config[service].enabled || place === 'own' ? [{ id: 'own' as const, label: `${app}, with its own quality or folder` }] : []),
          { id: 'separate', label: `A separate ${app}` },
        ];
        return (
          <fieldset key={service}>
            <legend className="text-sm font-semibold text-ink mb-1">Anime {noun} go to</legend>
            {choices.map((c) => (
              <label key={c.id} className="flex items-center gap-2.5 min-h-11 sm:min-h-9 text-sm text-ink cursor-pointer">
                <input
                  type="radio"
                  name={`anime-${service}`}
                  checked={place === c.id}
                  onChange={() => setPlaces((prev) => ({ ...prev, [service]: c.id }))}
                  className="w-4 h-4 accent-accent cursor-pointer"
                />
                {c.label}
              </label>
            ))}
            {place === 'own' && (
              <div className="mt-2 sm:ml-6 grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <QualityField
                  label="Quality for anime"
                  value={draft[service].anime_quality_profile_id ?? 0}
                  onChange={(v) => patch(service, { anime_quality_profile_id: v })}
                  test={known[service]}
                  same="The same quality"
                />
                <FolderField
                  label="Folder for anime"
                  value={draft[service].anime_root_folder ?? ''}
                  onChange={(v) => patch(service, { anime_root_folder: v })}
                  test={known[service]}
                  same="The same folder"
                  placeholder="/anime"
                />
                {service === 'sonarr' && (
                  <p className="md:col-span-2 text-[13px] text-ink-secondary">Sonarr is told these are anime, so episodes are numbered the right way.</p>
                )}
              </div>
            )}
            {place === 'separate' && (
              <div className="mt-2 sm:ml-6">
                <ConnectionFields
                  slot={slot}
                  saved={config[slot]}
                  draft={draft[slot]}
                  onChange={(p) => patch(slot, p)}
                  test={known[slot]}
                  onTest={(res) => setNewTests((prev) => ({ ...prev, [slot]: res }))}
                />
              </div>
            )}
          </fieldset>
        );
      })}
      <FormButtons saving={saving} error={error} onCancel={onCancel} />
    </form>
  );
}
