import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type InviteInspect, type SystemInfo, type User } from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import { AuthLayout } from './AuthLayout';
import { FORM_LINK, FORM_PRIMARY, FormError, PasswordField, TextField } from './FormField';

interface Props {
  systemInfo: SystemInfo;
  inviteToken?: string;
  onClearInvite?: () => void;
  onAuthenticated: (user: User) => void;
}

/** The server knows this invitation is used up, withdrawn, out of date or mistyped (rather than, say, being offline). */
function inviteIsDead(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 410);
}

const LOGIN_CODE_ERROR = {
  'invalid two-factor authentication code':
    'That code didn’t work. Try the newest code in your app, or a recovery code you haven’t used.',
};

/** First set-up, signing in, and accepting an invitation. */
export function AuthScreen({ systemInfo, inviteToken, onClearInvite, onAuthenticated }: Props) {
  const isSetup = systemInfo.setup_required;
  const isInvite = !isSetup && Boolean(inviteToken);

  const [inviteInfo, setInviteInfo] = useState<InviteInspect | null>(null);
  const [inviteDead, setInviteDead] = useState(false);
  const [inviteErr, setInviteErr] = useState('');
  const [inviteTry, setInviteTry] = useState(0);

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
    setInviteInfo(null);
    setInviteDead(false);
    setInviteErr('');
    if (!isInvite || !inviteToken) return;
    let cancelled = false;
    api
      .inspectInvite(inviteToken)
      .then((info) => {
        if (!cancelled) setInviteInfo(info);
      })
      .catch((err) => {
        if (cancelled) return;
        if (inviteIsDead(err)) setInviteDead(true);
        else setInviteErr(formatServerError(err, 'Something went wrong. Try again in a moment.'));
      });
    return () => {
      cancelled = true;
    };
  }, [isInvite, inviteToken, inviteTry]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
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
      } else if (isSetup && err instanceof ApiError && err.setupTokenRequired && !setupCodeRequired) {
        setSetupCodeRequired(true);
        setError('This server also needs its setup code, because you’re not on its home network.');
      } else if (isInvite && inviteIsDead(err)) {
        setInviteDead(true);
      } else {
        setError(
          formatServerError(
            err,
            isSetup || isInvite ? 'Couldn’t make your account. Try again.' : 'Couldn’t sign you in. Try again.',
            LOGIN_CODE_ERROR,
          ),
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (inviteDead) {
    return (
      <AuthLayout
        title="This invitation doesn’t work any more"
        intro="It may have expired, been used already, or been copied without its last few letters. Ask the person who sent it for a new one."
      >
        <button type="button" onClick={onClearInvite} className={`${FORM_PRIMARY} mt-[22px]`}>
          Go to sign in
        </button>
      </AuthLayout>
    );
  }
  if (inviteErr) {
    return (
      <AuthLayout title="Couldn’t check your invitation" intro={inviteErr}>
        <button type="button" onClick={() => setInviteTry((n) => n + 1)} className={`${FORM_PRIMARY} mt-[22px]`}>
          Try again
        </button>
      </AuthLayout>
    );
  }
  if (isInvite && !inviteInfo) {
    return (
      <AuthLayout title="You’re invited">
        <p role="status" className="mt-1.5 text-base text-ink-secondary">
          Checking your invitation…
        </p>
      </AuthLayout>
    );
  }

  const newAccount = isSetup || isInvite;
  return (
    <AuthLayout
      title={isSetup ? 'Welcome to Lune' : isInvite ? 'You’re invited' : 'Sign in'}
      intro={
        isSetup
          ? 'First, make your own account. You’ll use it to run this server.'
          : isInvite
            ? inviteInfo?.role === 'admin'
              ? 'Make an account to start watching. You’ll also be able to run this server.'
              : 'Make an account to start watching.'
            : undefined
      }
    >
      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        <TextField
          label="Username"
          type="text"
          name="username"
          required
          autoFocus
          minLength={newAccount ? 2 : undefined}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        {newAccount && (
          <TextField
            label="Your name"
            type="text"
            name="name"
            autoComplete="name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            hint="What other people see. You can leave this empty."
          />
        )}
        <PasswordField
          label="Password"
          name="password"
          required
          minLength={newAccount ? 8 : undefined}
          autoComplete={newAccount ? 'new-password' : 'current-password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={newAccount ? 'At least 8 characters' : undefined}
        />
        {isSetup && setupCodeRequired && (
          <TextField
            label="Setup code"
            type="text"
            name="setup-code"
            required
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            value={setupCode}
            onChange={(e) => setSetupCode(e.target.value)}
            placeholder="XXXX-XXXX-XXXX"
            className="font-mono tracking-wider"
            hint={
              <>
                It’s in the server’s log from when it started, after <code className="font-mono">setup_code</code>. If you
                chose your own with <code className="font-mono">LUNE_SETUP_TOKEN</code>, use that.
              </>
            }
          />
        )}
        {totpRequired && !newAccount && (
          <TextField
            label="Code"
            type="text"
            name="code"
            required
            autoFocus
            autoComplete="one-time-code"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            value={totpCode}
            onChange={(e) => setTotpCode(e.target.value)}
            className="font-mono tracking-wider"
            hint="The 6 digits in your authenticator app, or one of your recovery codes."
          />
        )}
        <FormError>{error}</FormError>
        <div className="pt-1.5">
          <button type="submit" aria-disabled={submitting || undefined} className={FORM_PRIMARY}>
            {newAccount
              ? submitting
                ? 'Creating your account…'
                : 'Create account'
              : submitting
                ? 'Signing in…'
                : 'Sign in'}
          </button>
        </div>
      </form>
      {isSetup && (
        <p className="mt-3.5 text-center text-[13px] text-ink-secondary">Next: choose where your films and shows are.</p>
      )}
      {isInvite && onClearInvite && (
        <div className="mt-2 text-center">
          <button type="button" onClick={onClearInvite} className={FORM_LINK}>
            I already have an account
          </button>
        </div>
      )}
      {systemInfo.version && (
        <p className="mt-10 text-center text-xs tabular-nums text-ink-muted">Lune {systemInfo.version}</p>
      )}
    </AuthLayout>
  );
}
