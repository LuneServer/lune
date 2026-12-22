import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Copy, Download, Loader2, Smartphone } from 'lucide-react';
import { encode as encodeQR } from 'uqr';
import { api, type TOTPSetupResponse } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { formatServerError } from '../lib/errorMessage';
import { codeDigits, groupKey, missedCodesAdvice, recoveryCodesFile } from '../lib/twoStep';
import { FIELD_CLASS, FORM_LINK, FORM_PRIMARY, FORM_SECONDARY, FormError, PasswordField } from './FormField';

export const WRONG_OWN_PASSWORD = { 'invalid username or password': 'That isn’t your password. Check it and try again.' };

/** True on a phone or tablet, which can't scan a code on its own screen. */
function onHandheld(): boolean {
  return window.matchMedia('(pointer: coarse), (max-width: 639.98px)').matches;
}

/** Copies text and shows a tick for a moment; says so if the browser refused. */
function CopyButton({ text, label, className, children }: { text: string; label: string; className: string; children?: ReactNode }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const Icon = state === 'copied' ? Check : Copy;
  const said = state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : '';
  return (
    <button
      type="button"
      onClick={async () => {
        setState((await copyText(text)) ? 'copied' : 'failed');
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState('idle'), 2500);
      }}
      aria-label={children ? undefined : label}
      title={children ? undefined : label}
      className={className}
    >
      <Icon className="w-4 h-4" aria-hidden="true" />
      {children && (said || children)}
      <span role="status" className="sr-only">
        {said}
      </span>
    </button>
  );
}

function QRCode({ url }: { url: string }) {
  const matrix = useMemo(() => encodeQR(url, { ecc: 'M', border: 2 }), [url]);
  const path = matrix.data
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
  return (
    <svg
      viewBox={`0 0 ${matrix.size} ${matrix.size}`}
      className="w-40 h-40 shrink-0 rounded-2xl bg-white p-1.5"
      shapeRendering="crispEdges"
      role="img"
      aria-label="Code to scan with an authenticator app"
    >
      <path d={path} fill="#09090B" />
    </svg>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3.5">
      <span
        aria-hidden="true"
        className="w-7 h-7 shrink-0 rounded-full border border-tone/20 grid place-items-center text-[13px] font-semibold tabular-nums text-ink"
      >
        {number}
      </span>
      <div className="flex-1 min-w-0">
        <h2 className="text-base font-semibold leading-7 text-ink">{title}</h2>
        {children}
      </div>
    </li>
  );
}

/**
 * Two-step sign-in in two steps: add Lune to an authenticator app, then prove it worked. A phone
 * starts with a button that opens the app and the key to paste; a computer starts with the QR code.
 * The key stays in memory only.
 */
export function TwoStepSetup({
  username,
  required,
  onEnabled,
  onAlreadyOn,
}: {
  username: string;
  onEnabled: (recoveryCodes: string[]) => void;
  /** An admin requires it, so this person can't turn it off themselves. */
  required: boolean;
  /**
   * They have read that it was on already: another tab or device finished first, or it was turned on
   * here and the answer with the recovery codes got lost.
   */
  onAlreadyOn: () => void;
}) {
  const [setup, setSetup] = useState<TOTPSetupResponse | null>(null);
  const [loadError, setLoadError] = useState('');
  const [handheld] = useState(onHandheld);
  const [scanning, setScanning] = useState(!handheld);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [alreadyOn, setAlreadyOn] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const attempt = useRef(0);

  const begin = useCallback(() => {
    const mine = ++attempt.current;
    setLoadError('');
    api
      .beginTOTPSetup()
      .then((res) => {
        if (attempt.current === mine) setSetup(res);
      })
      .catch((err) => {
        if (attempt.current !== mine) return;
        if (/already enabled/i.test(String(err?.message))) setAlreadyOn(true);
        else setLoadError(formatServerError(err, 'Couldn’t start this. Try again.'));
      });
  }, []);

  useEffect(() => {
    begin();
    return () => {
      attempt.current += 1;
    };
  }, [begin]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (code.length < 6) {
      setError('Type all 6 digits of the code.');
      codeRef.current?.focus();
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const res = await api.enableTOTP({ password, code });
      onEnabled(res.recovery_codes);
    } catch (err) {
      if (/already enabled/i.test(String((err as Error)?.message))) setAlreadyOn(true);
      else setError(formatServerError(err, 'Couldn’t turn this on. Try again.', WRONG_OWN_PASSWORD));
    } finally {
      setSubmitting(false);
    }
  }

  if (alreadyOn) {
    return (
      <div role="status" className="mt-6">
        <p className="text-base font-semibold text-ink">Two-step sign-in is on, but you haven’t seen your recovery codes here.</p>
        <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{missedCodesAdvice(required)}</p>
        <button type="button" onClick={onAlreadyOn} className={`${FORM_PRIMARY} mt-[22px]`}>
          Continue
        </button>
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="mt-6 space-y-4">
        <FormError>{loadError}</FormError>
        <button type="button" onClick={begin} className={FORM_SECONDARY}>
          Try again
        </button>
      </div>
    );
  }
  if (!setup) {
    return (
      <div role="status" className="mt-8 flex items-center gap-2.5 text-[15px] text-ink-secondary">
        <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
        Getting your key…
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6">
      {/* Lets password managers know whose password this is. */}
      <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
      <ol className="space-y-6">
        <Step number={1} title="Add Lune to your authenticator app">
          {setup.replaces_previous && (
            <p className="mt-1.5 text-sm leading-relaxed text-ink">
              This is a new key. If you’ve already added Lune to your app, delete that entry and add this one: the old
              one’s codes don’t work.
            </p>
          )}
          {scanning ? (
            <div className="mt-3 flex flex-col min-[420px]:flex-row min-[420px]:items-center gap-4 sm:gap-6">
              <QRCode url={setup.otpauth_url} />
              <div>
                <p className="text-sm leading-relaxed text-ink-secondary">
                  Scan this with {handheld ? 'another phone' : 'your phone'}. Apple Passwords, 1Password, Bitwarden and
                  Google Authenticator all work.
                </p>
                <button type="button" onClick={() => setScanning(false)} className={`${FORM_LINK} mt-1`}>
                  {handheld ? 'Use this phone instead' : 'Type a key instead'}
                </button>
              </div>
            </div>
          ) : (
            <>
              {handheld && (
                <a href={setup.otpauth_url} className={`${FORM_SECONDARY} mt-2.5 w-full min-h-12`}>
                  <Smartphone className="w-4 h-4" aria-hidden="true" />
                  Open authenticator app
                </a>
              )}
              <p className="mt-3 text-[13px] text-ink-secondary">
                {handheld ? 'Or paste this key into it:' : 'Type or paste this key into it:'}
              </p>
              <div className="mt-2 flex items-center min-h-12 rounded-xl bg-surface border border-tone/[0.08] pl-3.5 pr-0.5">
                <code className="flex-1 min-w-0 py-2.5 font-mono text-sm tracking-[0.04em] leading-relaxed text-ink select-all">
                  {groupKey(setup.secret)}
                </code>
                <CopyButton
                  text={setup.secret}
                  label="Copy key"
                  className="w-11 h-11 shrink-0 rounded-full grid place-items-center text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </div>
              <button type="button" onClick={() => setScanning(true)} className={`${FORM_LINK} mt-1`}>
                {handheld ? 'Scan a code with another phone' : 'Scan a code instead'}
              </button>
            </>
          )}
        </Step>
        <Step number={2} title="Type the 6-digit code it shows">
          <input
            ref={codeRef}
            type="text"
            name="code"
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="6-digit code"
            value={code}
            onChange={(e) => setCode(codeDigits(e.target.value))}
            className={`${FIELD_CLASS} h-14! mt-2.5 font-mono text-2xl! tracking-[0.3em]`}
          />
        </Step>
      </ol>
      <div className="mt-4">
        <PasswordField
          label="Your password"
          name="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <FormError className="mt-[18px]">{error}</FormError>
      <button type="submit" aria-disabled={submitting || undefined} className={`${FORM_PRIMARY} mt-[22px]`}>
        {submitting ? 'Turning on…' : 'Turn on'}
      </button>
    </form>
  );
}

/** The one time recovery codes are shown: read them, copy them or keep them in a file. */
export function RecoveryCodes({ codes, username, onDone }: { codes: string[]; username: string; onDone: () => void }) {
  function download() {
    const file = new Blob([recoveryCodesFile(codes, username, window.location.host)], { type: 'text/plain' });
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lune-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="mt-[22px]">
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-y-1 p-3.5 rounded-2xl bg-surface border border-tone/[0.08] font-mono text-base leading-9 text-center text-ink"
      >
        {codes.map((c) => (
          <li key={c} className="select-all">
            {c}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <CopyButton text={codes.join('\n')} label="Copy all" className={`${FORM_SECONDARY} flex-1`}>
          Copy all
        </CopyButton>
        <button type="button" onClick={download} className={`${FORM_SECONDARY} flex-1`}>
          <Download className="w-4 h-4" aria-hidden="true" />
          Download
        </button>
      </div>
      <button type="button" onClick={onDone} className={`${FORM_PRIMARY} mt-[22px]`}>
        I’ve saved them
      </button>
    </div>
  );
}

export const RECOVERY_TITLE = 'Save your recovery codes';
export const RECOVERY_INTRO =
  'If you lose your phone, one of these gets you in. Each works once, and they won’t be shown again.';
