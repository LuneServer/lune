import { useState, type FormEvent } from 'react';
import { Tv, CheckCircle2, AlertTriangle } from 'lucide-react';
import { api, ApiError, type PendingDevice } from '../lib/api';

/**
 * Approves an app's sign-in code. The device behind the code is shown first, so a code someone
 * sent you ("enter this to claim your prize") cannot quietly sign their own device into your
 * account.
 */
export function DevicePair() {
  const [code, setCode] = useState('');
  const [device, setDevice] = useState<PendingDevice | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'idle' | 'ok' | 'err'>('idle');
  const [message, setMessage] = useState('');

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

  return (
    <div className="max-w-md mx-auto rounded-2xl bg-surface border border-tone/10 p-7">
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
  );
}
