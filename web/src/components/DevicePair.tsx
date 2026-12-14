import { useEffect, useState, type FormEvent } from 'react';
import { Tv, Check, CheckCircle2, Copy, AlertTriangle, Shield, Trash2 } from 'lucide-react';
import {
  api,
  ApiError,
  type AirlockDevice,
  type AirlockPairWindow,
  type PendingDevice,
} from '../lib/api';
import { copyText } from '../lib/clipboard';

interface DevicePairProps {
  publicUrl?: string;
}

/**
 * Approves an app's sign-in code. The device behind the code is shown first, so a code someone
 * sent you ("enter this to claim your prize") cannot quietly sign their own device into your
 * account. When Airlock is active, also lets the user open a 10-minute Airlock pairing code for a
 * new TV/phone/browser and manage their own admitted Airlock devices.
 */
export function DevicePair({ publicUrl }: DevicePairProps) {
  const [code, setCode] = useState('');
  const [device, setDevice] = useState<PendingDevice | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'idle' | 'ok' | 'err'>('idle');
  const [message, setMessage] = useState('');

  // Airlock self-service pairing
  const [airlockActive, setAirlockActive] = useState(false);
  const [airlockDevices, setAirlockDevices] = useState<AirlockDevice[]>([]);
  const [pairLabel, setPairLabel] = useState('');
  const [pairWindow, setPairWindow] = useState<AirlockPairWindow | null>(null);
  const [pairUrlCopied, setPairUrlCopied] = useState(false);
  const [airlockBusy, setAirlockBusy] = useState(false);
  const [airlockErr, setAirlockErr] = useState('');
  const pairBaseOrigin = (publicUrl?.trim() || window.location.origin).replace(/\/+$/, '');

  async function refreshAirlock() {
    try {
      const st = await api.getAirlockStatus();
      setAirlockActive(Boolean(st.active));
      if (st.active) {
        const res = await api.listMyAirlockDevices();
        setAirlockDevices(res.devices ?? []);
      }
    } catch {
      setAirlockActive(false);
    }
  }

  useEffect(() => {
    void refreshAirlock();
  }, []);

  function fail(err: unknown, fallback: string) {
    setStatus('err');
    setMessage(err instanceof ApiError ? err.message : fallback);
  }

  async function handleLookup(e: FormEvent) {
    e.preventDefault();
    setStatus('idle');
    setMessage('');
    setBusy(true);
    try {
      setDevice(await api.lookupDevice(code));
    } catch (err) {
      fail(err, 'Invalid or expired code');
    } finally {
      setBusy(false);
    }
  }

  async function decide(approve: boolean) {
    if (!device) return;
    setBusy(true);
    try {
      if (approve) {
        await api.approveDevice(device.user_code);
        setStatus('ok');
        setMessage('Device authorized. Your app will sign in automatically within a few seconds.');
      } else {
        await api.denyDevice(device.user_code);
        setStatus('ok');
        setMessage('Sign-in request denied. That device was not given access.');
      }
      setDevice(null);
      setCode('');
    } catch (err) {
      fail(err, approve ? 'Could not authorize the device' : 'Could not deny the request');
      setDevice(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenAirlockPair(e: FormEvent) {
    e.preventDefault();
    setAirlockErr('');
    setAirlockBusy(true);
    try {
      const win = await api.openAirlockPair({ label: pairLabel.trim() || undefined });
      setPairWindow(win);
      setPairLabel('');
    } catch (err) {
      setAirlockErr(err instanceof ApiError ? err.message : 'Failed to generate Airlock pairing code');
    } finally {
      setAirlockBusy(false);
    }
  }

  async function handleRevokeOwnDevice(id: string) {
    setAirlockErr('');
    try {
      await api.revokeMyAirlockDevice(id);
      await refreshAirlock();
    } catch (err) {
      setAirlockErr(err instanceof ApiError ? err.message : 'Failed to revoke device');
    }
  }

  return (
    <div className="max-w-md mx-auto space-y-6">
      <div className="rounded-2xl bg-surface border border-tone/10 p-7">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-xl bg-tone/10 border border-tone/15 flex items-center justify-center text-ink">
            <Tv className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-ink">Pair a TV or Mobile App</h2>
            <p className="text-xs text-ink-secondary">Enter the 8-character code displayed on your device.</p>
          </div>
        </div>

        {device ? (
          <div className="space-y-4">
            <div className="rounded-xl bg-canvas border border-hairline p-4 text-sm">
              <p className="text-xs text-ink-secondary mb-2">This device is asking to sign in as you:</p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <dt className="text-ink-muted">Device</dt>
                <dd className="text-ink font-medium truncate">{device.client_name || 'Unnamed device'}</dd>
                <dt className="text-ink-muted">Address</dt>
                <dd className="text-ink font-mono text-xs self-center">{device.client_ip || 'Unknown'}</dd>
                <dt className="text-ink-muted">Requested</dt>
                <dd className="text-ink">{new Date(device.requested_at).toLocaleTimeString()}</dd>
                <dt className="text-ink-muted">Code</dt>
                <dd className="text-ink font-mono text-xs self-center tracking-wider">{device.user_code}</dd>
              </dl>
            </div>
            {!device.same_network && (
              <div className="flex items-start gap-2 rounded-lg bg-warning/10 border border-warning/30 p-3 text-xs text-warning">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  This device is not on your network. Only approve it if it is your own device and you started this
                  sign-in yourself. If someone sent you this code, deny it.
                </span>
              </div>
            )}
            <div className="flex gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide(false)}
                className="flex-1 rounded-lg bg-tone/10 hover:bg-tone/15 disabled:opacity-60 text-ink font-semibold text-sm py-2.5 transition-colors cursor-pointer"
              >
                Deny
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide(true)}
                className="flex-1 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm py-2.5 transition-colors cursor-pointer"
              >
                Authorize
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleLookup} className="space-y-4">
            <input
              type="text"
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="K7MP-4WQX"
              className="w-full text-center tracking-[0.25em] font-semibold tabular-nums text-xl rounded-xl bg-canvas border border-hairline py-3.5 text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm py-2.5 transition-colors cursor-pointer"
            >
              Continue
            </button>
          </form>
        )}

        {status === 'ok' && (
          <div className="mt-4 flex items-start gap-2 rounded-lg bg-healthy/10 border border-healthy/30 p-3 text-xs text-healthy">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{message}</span>
          </div>
        )}
        {status === 'err' && (
          <div className="mt-4 rounded-lg bg-danger/10 border border-danger/30 p-3 text-xs text-danger">
            {message}
          </div>
        )}
      </div>

      {airlockActive && (
        <div className="rounded-2xl bg-surface border border-tone/10 p-7 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-telemetry/15 border border-telemetry/25 flex items-center justify-center text-telemetry">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-ink">Add a TV or Device (Airlock)</h2>
              <p className="text-xs text-ink-secondary">
                Generate a 10-minute code. In a TV or mobile app, one code passes Airlock and signs
                in automatically; in a web browser, it admits the browser through Airlock (then
                sign in to Lune as usual).
              </p>
            </div>
          </div>

          <form onSubmit={handleOpenAirlockPair} className="flex gap-2">
            <input
              type="text"
              value={pairLabel}
              onChange={(e) => setPairLabel(e.target.value)}
              placeholder="Device name (e.g. Living Room TV)"
              className="flex-1 rounded-lg bg-canvas border border-hairline h-10 px-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
            />
            <button
              type="submit"
              disabled={airlockBusy}
              className="rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm h-10 px-3.5 cursor-pointer shrink-0"
            >
              Get Code
            </button>
          </form>

          {pairWindow && (
            <div className="rounded-xl bg-healthy/10 border border-healthy/30 p-4 text-center space-y-2">
              <div className="text-xs text-healthy font-medium">
                Enter this code in the Lune TV/mobile app (signs in automatically), or tap/share
                this one-click link to approve a web browser (no typing):
              </div>
              <div className="flex items-center justify-center gap-1.5 rounded-lg bg-canvas/80 border border-hairline px-2.5 py-1.5">
                <span className="font-mono text-xs text-ink truncate">
                  {`${pairBaseOrigin}${pairWindow.pair_path}`}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    if (await copyText(`${pairBaseOrigin}${pairWindow.pair_path}`)) {
                      setPairUrlCopied(true);
                      setTimeout(() => setPairUrlCopied(false), 2000);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded bg-elevated hover:bg-hairline px-2 py-0.5 text-[11px] font-medium text-ink cursor-pointer shrink-0"
                >
                  {pairUrlCopied ? (
                    <Check className="w-3 h-3 text-healthy" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {pairUrlCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="font-mono text-2xl font-bold tracking-[0.25em] text-ink">
                {pairWindow.code}
              </div>
              <div className="text-xs text-ink-secondary">
                Expires at {new Date(pairWindow.expires_at).toLocaleTimeString()} · single use
              </div>
            </div>
          )}

          {airlockErr && (
            <div className="rounded-lg bg-danger/10 border border-danger/30 p-3 text-xs text-danger">
              {airlockErr}
            </div>
          )}

          {airlockDevices.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-tone/[0.08]">
              <div className="text-xs font-medium text-ink-secondary">Your Admitted Devices</div>
              <div className="divide-y divide-tone/[0.06] rounded-lg border border-tone/[0.08] overflow-hidden">
                {airlockDevices
                  .filter((d) => !d.revoked_at)
                  .map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 bg-canvas/60 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-ink truncate">
                          {d.label}
                          {d.pending && (
                            <span className="ml-1.5 text-warning">(pending admin approval)</span>
                          )}
                        </div>
                        <div className="text-ink-muted">
                          {d.kind} · seen {new Date(d.last_seen_at).toLocaleDateString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevokeOwnDevice(d.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-elevated hover:bg-danger/15 hover:text-danger text-ink-secondary cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        Revoke
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
