import { useEffect, useState, type FormEvent } from 'react';
import { Tv, Check, CheckCircle2, Copy, AlertTriangle, Shield, Trash2 } from 'lucide-react';
import {
  api,
  type AirlockDevice,
  type AirlockPairWindow,
  type PendingDevice,
} from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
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
    setMessage(formatServerError(err, fallback, { 'resource not found': 'That code isn’t right, or it has run out. Check the code on your device.' }));
  }

  async function handleLookup(e: FormEvent) {
    e.preventDefault();
    setStatus('idle');
    setMessage('');
    setBusy(true);
    try {
      setDevice(await api.lookupDevice(code));
    } catch (err) {
      fail(err, 'Couldn’t check that code. Try again.');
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
      fail(err, approve ? 'Couldn’t sign the device in. Try again.' : 'Couldn’t turn the request down. Try again.');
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
      setAirlockErr(formatServerError(err, 'Couldn’t make a pairing code. Try again.'));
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
      setAirlockErr(formatServerError(err, 'Couldn’t remove this device. Try again.'));
    }
  }

  return (
    <div className="max-w-lg mx-auto space-y-6">
      <header className="space-y-2">
        <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-none text-ink">
          Pair a device
        </h1>
        <p className="text-[15px] text-ink-secondary">
          Approve a sign-in code shown on a TV or mobile app.
        </p>
      </header>

      <section className="rounded-[24px] bg-surface border border-tone/10 p-6 sm:p-7 space-y-5">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 shrink-0 rounded-2xl bg-tone/[0.08] border border-tone/12 grid place-items-center text-ink">
            <Tv className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">Approve sign-in code</h2>
            <p className="text-sm text-ink-secondary">Enter the 8-character code displayed on your device.</p>
          </div>
        </div>

        {device ? (
          <div className="space-y-4">
            <div className="rounded-2xl bg-canvas border border-tone/10 p-4 text-sm">
              <p className="text-xs text-ink-secondary mb-2.5">This device is asking to sign in as you:</p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                <dt className="text-ink-secondary">Device</dt>
                <dd className="text-ink font-medium truncate">{device.client_name || 'Unnamed device'}</dd>
                <dt className="text-ink-secondary">Address</dt>
                <dd className="text-ink font-mono text-xs self-center">{device.client_ip || 'Unknown'}</dd>
                <dt className="text-ink-secondary">Requested</dt>
                <dd className="text-ink tabular-nums">{new Date(device.requested_at).toLocaleTimeString()}</dd>
                <dt className="text-ink-secondary">Code</dt>
                <dd className="text-ink font-mono text-xs self-center tracking-wider">{device.user_code}</dd>
              </dl>
            </div>
            {!device.same_network && (
              <div className="flex items-start gap-2.5 rounded-xl bg-warning/10 border border-warning/30 p-3.5 text-xs text-warning leading-relaxed">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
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
                className="flex-1 h-12 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] disabled:opacity-60 text-ink font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                Deny
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide(true)}
                className="flex-1 h-12 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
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
              aria-label="8-character pairing code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="K7MP-4WQX"
              className="w-full text-center tracking-[0.25em] font-semibold tabular-nums text-xl rounded-2xl bg-canvas border border-tone/12 py-3.5 px-4 text-ink placeholder:font-normal placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full h-12 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-[15px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              Continue
            </button>
          </form>
        )}

        {status === 'ok' && (
          <div role="status" className="flex items-start gap-2.5 rounded-xl bg-healthy/10 border border-healthy/30 p-3.5 text-sm text-healthy">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{message}</span>
          </div>
        )}
        {status === 'err' && (
          <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 p-3.5 text-sm text-danger">
            {message}
          </div>
        )}
      </section>

      {airlockActive && (
        <section className="rounded-[24px] bg-surface border border-tone/10 p-6 sm:p-7 space-y-5">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 shrink-0 rounded-2xl bg-tone/[0.08] border border-tone/12 grid place-items-center text-ink">
              <Shield className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">Add a TV or device (Airlock)</h2>
              <p className="text-sm text-ink-secondary mt-0.5 leading-relaxed">
                Generate a 10-minute code. In a TV or mobile app, one code passes Airlock and signs
                in automatically; in a web browser, it admits the browser through Airlock.
              </p>
            </div>
          </div>

          <form onSubmit={handleOpenAirlockPair} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              aria-label="Device name"
              value={pairLabel}
              onChange={(e) => setPairLabel(e.target.value)}
              placeholder="Device name (e.g. Living Room TV)"
              className="w-full sm:flex-1 sm:min-w-0 rounded-xl bg-canvas border border-tone/12 h-11 px-4 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
            <button
              type="submit"
              disabled={airlockBusy}
              className="rounded-full bg-tone/[0.1] hover:bg-tone/[0.16] disabled:opacity-50 text-ink font-semibold text-sm h-11 px-5 transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              Get code
            </button>
          </form>

          {pairWindow && (
            <div className="rounded-2xl bg-healthy/10 border border-healthy/30 p-4 text-center space-y-2.5">
              <div className="text-xs text-healthy font-medium leading-relaxed">
                Enter this code in the Lune TV/mobile app (signs in automatically), or share this
                one-click link to approve a web browser:
              </div>
              <div className="flex items-center justify-between gap-2 rounded-xl bg-canvas border border-tone/10 pl-3 pr-1.5 py-1">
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
                  className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] h-11 px-4 text-xs font-semibold text-ink transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  {pairUrlCopied ? (
                    <Check className="w-3.5 h-3.5 text-healthy" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {pairUrlCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="font-mono text-2xl font-bold tracking-[0.25em] text-ink tabular-nums">
                {pairWindow.code}
              </div>
              <div className="text-xs text-ink-secondary tabular-nums">
                Expires at {new Date(pairWindow.expires_at).toLocaleTimeString()} · single use
              </div>
            </div>
          )}

          {airlockErr && (
            <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 p-3.5 text-sm text-danger">
              {airlockErr}
            </div>
          )}

          {airlockDevices.length > 0 && (
            <div className="space-y-2.5 pt-3 border-t border-tone/[0.08]">
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary">
                Your admitted devices
              </div>
              <div className="divide-y divide-tone/[0.06] rounded-2xl border border-tone/[0.08] overflow-hidden">
                {airlockDevices
                  .filter((d) => !d.revoked_at)
                  .map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 bg-canvas text-xs"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink truncate">
                          {d.label}
                          {d.pending && (
                            <span className="ml-1.5 text-warning">(pending admin approval)</span>
                          )}
                        </div>
                        <div className="text-ink-secondary tabular-nums mt-0.5">
                          {d.kind} · seen {new Date(d.last_seen_at).toLocaleDateString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevokeOwnDevice(d.id)}
                        className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-danger/15 hover:text-danger text-ink-secondary font-semibold transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Revoke
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
