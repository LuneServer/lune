import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, Copy, Loader2, LogOut } from 'lucide-react';
import { encode as encodeQR } from 'uqr';
import { api, ApiError, type TOTPSetupResponse, type User } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { LuneMark } from './LuneMark';
import { ThemeSwitcher } from './ThemeSwitcher';

interface Props {
  user: User;
  onCompleted: () => void;
  onSignOut: () => void;
}

export function TotpEnrollmentScreen({ user, onCompleted, onSignOut }: Props) {
  const [setup, setSetup] = useState<TOTPSetupResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [showManualKey, setShowManualKey] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api
      .beginTOTPSetup()
      .then((res) => {
        if (!cancelled) setSetup(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Failed to initialize 2FA setup');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const qrMatrix = useMemo(() => {
    if (!setup?.otpauth_url) return null;
    return encodeQR(setup.otpauth_url, { ecc: 'M', border: 2 });
  }, [setup?.otpauth_url]);

  async function handleEnable(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await api.enableTOTP({ password, code: code.trim() });
      setRecoveryCodes(res.recovery_codes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to verify 2FA code');
    } finally {
      setSubmitting(false);
    }
  }

  const fieldClass =
    'w-full h-11 rounded-xl bg-canvas border border-tone/12 px-4 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 transition-colors';

  return (
    <div className="lune-backdrop min-h-dvh flex flex-col p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-end gap-2.5 mb-4">
        <ThemeSwitcher variant="labeled" />
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-surface border border-tone/10 text-sm font-medium text-ink-secondary hover:text-ink hover:bg-elevated transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
          Sign out
        </button>
      </div>

      <div className="flex-1 flex items-center justify-center">
        <div className="w-full max-w-[440px] rounded-[28px] bg-surface border border-tone/10 p-6 sm:p-8 shadow-[var(--lune-shadow-card)] space-y-5">
          <div className="flex flex-col items-center text-center">
            <div className="w-14 h-14 rounded-2xl bg-elevated border border-tone/10 grid place-items-center mb-3.5">
              <LuneMark alt="Lune" className="w-9 h-9" />
            </div>
            <h1 className="text-[26px] font-bold tracking-[-0.025em] leading-tight text-ink">
              Secure your account, {user.display_name}
            </h1>
            <p className="text-sm text-ink-secondary mt-1.5 leading-relaxed">
              Two-factor authentication is required by your server administrator before accessing Lune.
            </p>
          </div>

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-ink-secondary">
              <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
              Generating authenticator key…
            </div>
          ) : recoveryCodes ? (
            <div className="space-y-4">
              <div className="rounded-2xl bg-healthy/10 border border-healthy/30 p-4 space-y-2.5">
                <div className="text-sm font-semibold text-healthy">
                  2FA Enabled — Save Your Recovery Codes
                </div>
                <p className="text-xs text-ink-secondary leading-relaxed">
                  Store these one-time recovery codes somewhere safe. Each code can be used once if
                  you lose access to your authenticator app.
                </p>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-xs text-ink">
                  {recoveryCodes.map((c) => (
                    <div
                      key={c}
                      className="rounded-lg bg-canvas border border-tone/10 px-2.5 py-1.5 text-center select-all"
                    >
                      {c}
                    </div>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={onCompleted}
                className="w-full h-12 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-[15px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                Continue to Lune
              </button>
            </div>
          ) : (
            <form onSubmit={handleEnable} className="space-y-4">
              <p className="text-sm text-ink-secondary text-center leading-relaxed">
                Scan this QR code with your authenticator app (1Password, Apple Passwords, Bitwarden,
                Google Authenticator), then confirm below.
              </p>

              {qrMatrix && setup && (
                <div className="flex flex-col items-center gap-2.5">
                  <div className="rounded-2xl bg-white p-3 shadow-sm border border-tone/10">
                    <svg
                      viewBox={`0 0 ${qrMatrix.size} ${qrMatrix.size}`}
                      className="w-44 h-44 block"
                      shapeRendering="crispEdges"
                      role="img"
                      aria-label="Two-factor authentication QR code"
                    >
                      <rect width={qrMatrix.size} height={qrMatrix.size} fill="#FFFFFF" />
                      {qrMatrix.data.map((row, y) =>
                        row.map((cell, x) =>
                          cell ? (
                            <rect
                              key={`${x}-${y}`}
                              x={x}
                              y={y}
                              width={1}
                              height={1}
                              fill="#09090B"
                            />
                          ) : null,
                        ),
                      )}
                    </svg>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowManualKey((v) => !v)}
                    className="min-h-11 px-3 rounded-full text-xs font-medium text-ink-secondary hover:text-ink underline underline-offset-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    {showManualKey ? 'Hide manual setup key' : "Can't scan? Enter setup key manually"}
                  </button>
                </div>
              )}

              {showManualKey && setup && (
                <div className="flex items-center gap-2">
                  <code className="flex-1 rounded-xl bg-canvas border border-tone/12 px-3 py-2.5 text-xs font-mono text-ink break-all select-all">
                    {setup.secret}
                  </code>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!(await copyText(setup.secret))) return;
                      setCopiedSecret(true);
                      setTimeout(() => setCopiedSecret(false), 1800);
                    }}
                    aria-label="Copy setup secret"
                    className="w-11 h-11 shrink-0 rounded-full grid place-items-center bg-tone/[0.08] hover:bg-tone/[0.14] text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    title="Copy secret"
                  >
                    {copiedSecret ? (
                      <Check className="w-4 h-4 text-healthy" aria-hidden="true" />
                    ) : (
                      <Copy className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}

              <div className="space-y-3">
                <div>
                  <label htmlFor="totp-enroll-password" className="block text-xs font-medium text-ink-secondary mb-1.5">
                    Confirm password
                  </label>
                  <input
                    id="totp-enroll-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className={fieldClass}
                  />
                </div>
                <div>
                  <label htmlFor="totp-enroll-code" className="block text-xs font-medium text-ink-secondary mb-1.5">
                    6-digit authenticator code
                  </label>
                  <input
                    id="totp-enroll-code"
                    type="text"
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="123456"
                    className={`${fieldClass} font-mono tracking-wider tabular-nums`}
                  />
                </div>
              </div>

              {error && (
                <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || !password || code.trim().length < 6}
                className="w-full h-12 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-[15px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                {submitting ? 'Verifying…' : 'Verify & Enable 2FA'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
