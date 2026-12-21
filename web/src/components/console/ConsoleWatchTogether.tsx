import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, X } from 'lucide-react';
import { api, ApiError, type TogetherRoom, type WatchTogetherConfig } from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { formatTogetherCode } from '../../lib/watchTogether';
import { Switch } from '../Switch';
import { LearnMore } from './LearnMore';
import { PANEL } from './ui';

const STATE_LABEL: Record<TogetherRoom['state'], string> = {
  lobby: 'In lobby',
  playing: 'Playing',
  paused: 'Paused',
  waiting: 'Waiting',
};

/** Console › Playback card: Watch Together on/off, room size, and live rooms. */
export function ConsoleWatchTogether() {
  const [cfg, setCfg] = useState<WatchTogetherConfig | null>(null);
  const [rooms, setRooms] = useState<TogetherRoom[]>([]);
  const [sizeInput, setSizeInput] = useState('8');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');

  const load = () =>
    api
      .adminGetTogether()
      .then((res) => {
        setCfg(res.config);
        setSizeInput(String(res.config.max_participants));
        setRooms(res.rooms);
      })
      .catch((e) =>
        setErr(
          e instanceof ApiError
            ? formatServerError(e.message, 'Couldn’t load Watch Together settings.')
            : 'Couldn’t load Watch Together settings.',
        ),
      );

  useEffect(() => {
    void load();
  }, []);

  async function save(next: WatchTogetherConfig) {
    setSaving(true);
    setErr('');
    setSaved(false);
    try {
      const res = await api.adminSaveTogetherConfig(next);
      setCfg(res);
      setSizeInput(String(res.max_participants));
      setSaved(true);
      if (!res.enabled) setRooms([]);
    } catch (e) {
      setErr(
        e instanceof ApiError
          ? formatServerError(e.message, 'Couldn’t save Watch Together settings.')
          : 'Couldn’t save Watch Together settings.',
      );
    } finally {
      setSaving(false);
    }
  }

  function saveSize() {
    if (!cfg) return;
    const n = Number.parseInt(sizeInput.trim(), 10);
    if (!Number.isFinite(n) || n < 2 || n > 16) {
      setErr('People per room must be between 2 and 16.');
      return;
    }
    if (n !== cfg.max_participants) void save({ ...cfg, max_participants: n });
  }

  return (
    <div className={`${PANEL} p-5 sm:p-6 space-y-5`}>
      <div>
        <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Watch Together</h2>
        <p className="text-sm text-ink-secondary mt-0.5">
          Let people on this server watch in sync from their own devices.
        </p>
        <LearnMore>
          <p>
            Each person streams separately, so a room can use one transcode per person. Everyone’s library access
            and content rating limits still apply.
          </p>
        </LearnMore>
      </div>

      <div className="divide-y divide-tone/[0.08]">
        <div className="py-4 first:pt-1 flex items-start justify-between gap-4">
          <div className="space-y-1 max-w-lg">
            <div className="text-sm font-medium text-ink">Allow Watch Together</div>
            <p className="text-[13px] leading-relaxed text-ink-secondary">Turning this off ends every room.</p>
          </div>
          <Switch
            checked={cfg?.enabled ?? false}
            loading={!cfg}
            disabled={saving}
            onChange={(v) => cfg && void save({ ...cfg, enabled: v })}
            label="Allow Watch Together"
          />
        </div>

        <div className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1 max-w-lg">
            <label htmlFor="lune-together-size" className="block text-sm font-medium text-ink">
              People per room
            </label>
            <p className="text-[13px] leading-relaxed text-ink-secondary">Between 2 and 16. Default 8.</p>
          </div>
          <input
            id="lune-together-size"
            type="number"
            min={2}
            max={16}
            step={1}
            inputMode="numeric"
            disabled={!cfg || saving}
            value={sizeInput}
            onChange={(e) => {
              setSizeInput(e.target.value);
              setErr('');
              setSaved(false);
            }}
            onBlur={saveSize}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                saveSize();
              }
            }}
            className="w-20 rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          />
        </div>

        <div className="py-4 last:pb-1 space-y-2">
          <div className="text-sm font-medium text-ink">Active rooms</div>
          {!cfg ? (
            <div aria-busy="true" className="h-4 w-36 rounded-full bg-tone/[0.08] animate-pulse" />
          ) : rooms.length === 0 ? (
            <p className="text-[13px] text-ink-secondary">No rooms right now.</p>
          ) : (
            <ul className="space-y-1.5">
              {rooms.map((r) => {
                const host = r.members.find((m) => m.is_host);
                return (
                  <li
                    key={r.id}
                    className="flex items-center justify-between gap-3 rounded-2xl bg-canvas border border-tone/[0.08] px-3 py-2"
                  >
                    <div className="min-w-0 text-sm">
                      <span className="font-semibold tabular-nums text-ink">{formatTogetherCode(r.code)}</span>
                      <span className="text-ink-secondary">
                        {' · '}
                        {host ? `Hosted by ${host.display_name}` : 'No host'} · {r.members.length}{' '}
                        {r.members.length === 1 ? 'person' : 'people'} · {STATE_LABEL[r.state]}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.adminEndTogetherRoom(r.id);
                          setRooms((prev) => prev.filter((x) => x.id !== r.id));
                        } catch (e) {
                          setErr(
                            e instanceof ApiError
                              ? formatServerError(e.message, 'Couldn’t end that room.')
                              : 'Couldn’t end that room.',
                          );
                        }
                      }}
                      className="inline-flex items-center gap-1 h-11 px-4 rounded-full text-sm font-medium text-ink-secondary hover:text-danger hover:bg-danger/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                      End
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {saving && (
        <div className="flex items-center gap-2 text-sm text-ink-secondary">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving…
        </div>
      )}
      {err && (
        <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">{err}</div>
      )}
      {saved && !err && (
        <div className="rounded-2xl bg-healthy/10 border border-healthy/30 px-3.5 py-2.5 text-sm text-healthy flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          Saved.
        </div>
      )}
    </div>
  );
}
