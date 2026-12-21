import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type InviteInspect, type SystemInfo, type User } from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import { LuneMark } from './LuneMark';
import { ThemeSwitcher } from './ThemeSwitcher';

interface Props {
  systemInfo: SystemInfo;
  inviteToken?: string;
  onClearInvite?: () => void;
  onAuthenticated: (user: User) => void;
}

export function AuthScreen({ systemInfo, inviteToken, onClearInvite, onAuthenticated }: Props) {
  const isSetup = systemInfo.setup_required;
  const isInvite = !isSetup && Boolean(inviteToken);

  const [inviteInfo, setInviteInfo] = useState<InviteInspect | null>(null);
  const [inviteLoading, setInviteLoading] = useState(isInvite);
  const [inviteErr, setInviteErr] = useState('');

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [totpRequired, setTotpRequired] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  // The one-time setup code from the server log, needed unless this is a local-mode server
  // reached from the LAN. The server can also ask for it on submit (older info, changed network).
  const [setupCodeRequired, setSetupCodeRequired] = useState(Boolean(systemInfo.setup_token_required));
  const [setupCode, setSetupCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isInvite || !inviteToken) {
      setInviteInfo(null);
      setInviteLoading(false);
      setInviteErr('');
      return;
    }
    let cancelled = false;
    setInviteLoading(true);
    setInviteErr('');
    api
      .inspectInvite(inviteToken)
      .then((info) => {
        if (!cancelled) setInviteInfo(info);
      })
      .catch((err) => {
        if (!cancelled) {
          setInviteErr(
            err instanceof ApiError
              ? formatServerError(err, 'This invitation link is invalid or has expired.')
              : 'This invitation link is invalid or has expired.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setInviteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isInvite, inviteToken]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = isSetup
        ? await api.setup({
            username,
            display_name: displayName || undefined,
            password,
            setup_token: setupCodeRequired ? setupCode.trim() : undefined,
          })
        : isInvite && inviteToken
          ? await api.acceptInvite(inviteToken, {
              username,
              display_name: displayName || undefined,
              password,
            })
          : await api.login({
              username,
              password,
              totp_code: totpRequired ? totpCode.trim() : undefined,
            });
      (document.activeElement as HTMLElement | null)?.blur();
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.totpRequired) {
        setTotpRequired(true);
        setError('');
      } else if (isSetup && err instanceof ApiError && err.setupTokenRequired && !setupCodeRequired) {
        setSetupCodeRequired(true);
        setError('');
      } else {
        setError(
          err instanceof ApiError
            ? formatServerError(err, 'Unable to sign in. Please try again.')
            : 'Unable to reach Lune Server.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  const fieldClass =
    'w-full h-11 rounded-xl bg-canvas border border-tone/12 px-4 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 transition-colors';

  return (
    <div className="lune-backdrop min-h-dvh flex flex-col p-4 sm:p-6">
      <div className="flex justify-end mb-4">
        <ThemeSwitcher variant="labeled" />
      </div>

      <div className="flex-1 flex items-center justify-center">
        <div className="w-full max-w-[420px] rounded-[28px] bg-surface border border-tone/10 p-6 sm:p-8 shadow-[var(--lune-shadow-card)]">
          <div className="flex flex-col items-center text-center mb-7">
            <div className="w-14 h-14 rounded-2xl bg-elevated border border-tone/10 grid place-items-center mb-4">
              <LuneMark alt="Lune" className="w-9 h-9" />
            </div>
            <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-tight text-ink">Lune</h1>
            <p className="text-sm text-ink-secondary mt-1">{systemInfo.tagline}</p>
          </div>

          {isInvite && inviteLoading ? (
            <div className="py-10 text-center text-sm text-ink-secondary">Validating invitation…</div>
          ) : isInvite && inviteErr ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
                {inviteErr}
              </div>
              {onClearInvite && (
                <button
                  type="button"
                  onClick={onClearInvite}
                  className="w-full h-12 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-ink font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  Back to sign in
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mb-6">
                <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
                  {isSetup ? 'Initialize your server' : isInvite ? 'Accept invitation' : 'Sign in'}
                </h2>
                <p className="text-sm text-ink-secondary mt-1 leading-relaxed">
                  {isSetup
                    ? 'Create the primary administrator account for this Lune node.'
                    : isInvite
                      ? `Create your ${inviteInfo?.role ?? 'member'} account${inviteInfo?.label ? ` (${inviteInfo.label})` : ''} to join this Lune server.`
                      : 'Sign in to browse and stream your personal library.'}
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label htmlFor="auth-username" className="block text-xs font-medium text-ink-secondary mb-1.5">
                    Username
                  </label>
                  <input
                    id="auth-username"
                    type="text"
                    required
                    autoFocus
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="username"
                    className={fieldClass}
                  />
                </div>

                {(isSetup || isInvite) && (
                  <div>
                    <label htmlFor="auth-display-name" className="block text-xs font-medium text-ink-secondary mb-1.5">
                      Display name
                    </label>
                    <input
                      id="auth-display-name"
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Optional"
                      className={fieldClass}
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="auth-password" className="block text-xs font-medium text-ink-secondary mb-1.5">
                    Password
                  </label>
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={isSetup || isInvite ? 8 : 1}
                    autoComplete={isSetup || isInvite ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={isSetup || isInvite ? 'Minimum 8 characters' : 'Password'}
                    className={fieldClass}
                  />
                </div>

                {isSetup && setupCodeRequired && (
                  <div>
                    <label htmlFor="auth-setup-code" className="block text-xs font-medium text-ink-secondary mb-1.5">
                      Setup code
                    </label>
                    <input
                      id="auth-setup-code"
                      type="text"
                      required
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      value={setupCode}
                      onChange={(e) => setSetupCode(e.target.value)}
                      placeholder="XXXX-XXXX-XXXX"
                      className={`${fieldClass} font-mono tracking-wider`}
                    />
                    <p className="text-xs text-ink-secondary mt-1.5 leading-relaxed">
                      Printed in the server log at startup (<span className="font-mono">setup_code</span>), or{' '}
                      <span className="font-mono">LUNE_SETUP_TOKEN</span>.
                    </p>
                  </div>
                )}

                {totpRequired && !isSetup && !isInvite && (
                  <div>
                    <label htmlFor="auth-totp-code" className="block text-xs font-medium text-ink-secondary mb-1.5">
                      Authenticator or recovery code
                    </label>
                    <input
                      id="auth-totp-code"
                      type="text"
                      required
                      autoFocus
                      autoComplete="one-time-code"
                      inputMode="text"
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      placeholder="123456 or XXXX-XXXX"
                      className={`${fieldClass} font-mono tracking-wider`}
                    />
                    <p className="text-xs text-ink-secondary mt-1.5 leading-relaxed">
                      Enter the 6-digit code from your authenticator app or a one-time recovery code.
                    </p>
                  </div>
                )}

                {error && (
                  <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-12 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-[15px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  {submitting
                    ? 'Authenticating…'
                    : isSetup
                      ? 'Create administrator'
                      : isInvite
                        ? 'Create account'
                        : 'Sign in'}
                </button>

                {isInvite && onClearInvite && (
                  <button
                    type="button"
                    onClick={onClearInvite}
                    className="w-full min-h-11 text-center text-sm text-ink-secondary hover:text-ink transition-colors cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    Already have an account? Sign in
                  </button>
                )}
              </form>
            </>
          )}

          {systemInfo.version && (
            <div className="mt-6 pt-4 border-t border-tone/[0.08] text-center text-xs tabular-nums text-ink-secondary">
              Lune {systemInfo.version}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
