import { useState, type FormEvent, type ReactNode } from 'react';
import { api, withCacheBust, type User } from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { loadOwnProfile } from '../../lib/ownProfile';
import { useWarnBeforeUnload } from '../../lib/useWarnBeforeUnload';
import { FORM_LINK, FORM_PRIMARY, FormError, PasswordField, TextField } from '../FormField';
import { ProfileIconPicker } from '../ProfileAvatar';
import { RECOVERY_INTRO, RecoveryCodes, TwoStepSetup, WRONG_OWN_PASSWORD } from '../TwoStep';

/** The small forms that open from Settings › Account. Each saves with its own button. */
export type AccountForm = 'name' | 'picture' | 'password' | 'two-step-on' | 'two-step-off' | 'pin' | 'pin-off';

export const FORM_TITLES: Record<AccountForm, string> = {
  name: 'Change name',
  picture: 'Picture',
  password: 'Change password',
  'two-step-on': 'Two-step sign-in',
  'two-step-off': 'Turn off two-step sign-in',
  pin: 'Profile PIN',
  'pin-off': 'Remove PIN',
};

interface FormProps {
  user: User;
  /** The change is stored: update the app and go back to the list. */
  onDone: (changes: Partial<User>, message: string) => void;
}

/** Runs one save at a time and keeps what went wrong for the form to show. */
function useSubmit(userId: string, fallback: string, overrides?: Record<string, string>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useWarnBeforeUnload(busy);
  async function submit(e: FormEvent, action: () => Promise<void>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await loadOwnProfile(userId);
      await action();
    } catch (err) {
      setError(formatServerError(err, fallback, overrides));
      setBusy(false);
    }
  }
  return { busy, error, submit, setError };
}

function SubmitButton({ busy, busyLabel, children }: { busy: boolean; busyLabel: string; children: ReactNode }) {
  return (
    <button type="submit" aria-disabled={busy || undefined} className={`${FORM_PRIMARY} mt-1.5`}>
      {busy ? busyLabel : children}
    </button>
  );
}

/** Lets password managers know whose password this is. */
function AccountName({ user }: { user: User }) {
  return <input type="text" name="username" autoComplete="username" value={user.username} readOnly hidden />;
}

export function NameForm({ user, onDone }: FormProps) {
  const [name, setName] = useState(user.display_name);
  const { busy, error, submit } = useSubmit(user.id, 'Couldn’t change your name. Try again.');
  return (
    <form
      className="space-y-4"
      onSubmit={(e) =>
        submit(e, async () => {
          const updated = await api.updateUserProfile({ display_name: name.trim() || user.username, for_user_id: user.id });
          onDone({ display_name: updated.display_name }, 'Saved');
        })
      }
    >
      <TextField
        label="Name"
        name="name"
        autoComplete="name"
        autoFocus
        maxLength={64}
        value={name}
        onChange={(e) => setName(e.target.value)}
        hint="What other people on this server see. Leave it empty to use your username."
      />
      <FormError>{error}</FormError>
      <SubmitButton busy={busy} busyLabel="Saving…">
        Save name
      </SubmitButton>
    </form>
  );
}

/** Pictures apply as soon as they are picked, like everything else outside the forms. */
export function PictureForm({ user, onSaved }: { user: User; onSaved: (changes: Partial<User>) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [icon, setIcon] = useState(user.avatar_icon ?? '');
  useWarnBeforeUnload(busy);

  async function run(action: () => Promise<Partial<User>>, fallback: string) {
    setBusy(true);
    setError('');
    try {
      await loadOwnProfile(user.id);
      onSaved(await action());
    } catch (err) {
      setIcon(user.avatar_icon ?? '');
      setError(formatServerError(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ProfileIconPicker
      displayName={user.display_name}
      username={user.username}
      value={icon}
      onChange={(next) => {
        setIcon(next);
        void run(async () => {
          const updated = await api.updateUserProfile({ avatar_icon: next, for_user_id: user.id });
          return { avatar_icon: updated.avatar_icon };
        }, 'Couldn’t change your picture. Try again.');
      }}
      avatarUrl={user.avatar_url}
      onUploadPhoto={(file) =>
        run(async () => {
          const updated = await api.uploadAvatar(file);
          return {
            avatar_url: updated.avatar_url ? withCacheBust(updated.avatar_url, Date.now()) : undefined,
            avatar_icon: updated.avatar_icon,
          };
        }, 'Couldn’t upload that photo. Try again, or choose another one.')
      }
      onRemovePhoto={() =>
        run(async () => {
          const updated = await api.deleteAvatar();
          return { avatar_url: undefined, avatar_icon: updated.avatar_icon };
        }, 'Couldn’t remove your photo. Try again.')
      }
      photoBusy={busy}
      error={error}
    />
  );
}

export function PasswordForm({ user, onDone }: FormProps) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const { busy, error, submit } = useSubmit(user.id, 'Couldn’t change your password. Try again.', WRONG_OWN_PASSWORD);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) =>
        submit(e, async () => {
          await api.changePassword({ current_password: current, new_password: next });
          onDone({}, 'Password changed');
        })
      }
    >
      <AccountName user={user} />
      <PasswordField
        label="Current password"
        name="current-password"
        required
        autoFocus
        autoComplete="current-password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
      />
      <PasswordField
        label="New password"
        name="new-password"
        required
        minLength={8}
        autoComplete="new-password"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        hint="At least 8 characters"
      />
      <p className="text-sm text-ink-secondary leading-snug">
        Devices signed in as you will be signed out, except this one. Other profiles on this account stay signed in.
      </p>
      <FormError>{error}</FormError>
      <SubmitButton busy={busy} busyLabel="Changing…">
        Change password
      </SubmitButton>
    </form>
  );
}

/** Turning two-step sign-in on ends with the recovery codes, which only "I've saved them" closes. */
export function TwoStepOnForm({
  user,
  onDone,
  onShowingCodes,
}: FormProps & { onShowingCodes: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  if (codes) {
    return (
      <>
        <p className="text-base text-ink-secondary leading-normal">{RECOVERY_INTRO}</p>
        <RecoveryCodes
          codes={codes}
          username={user.username}
          onDone={() => onDone({ totp_enabled: true }, 'Two-step sign-in is on')}
        />
      </>
    );
  }
  return (
    <>
      <p className="text-base text-ink-secondary leading-normal">
        Lune will ask for a code from your phone as well as your password when you sign in.
      </p>
      <TwoStepSetup
        username={user.username}
        onEnabled={(next) => {
          setCodes(next);
          onShowingCodes();
        }}
        required={user.totp_required === true}
        onAlreadyOn={() => onDone({ totp_enabled: true }, 'Two-step sign-in is on')}
      />
    </>
  );
}

export function TwoStepOffForm({ user, onDone }: FormProps) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const { busy, error, submit } = useSubmit(user.id, 'Couldn’t turn this off. Try again.', WRONG_OWN_PASSWORD);
  return (
    <form
      className="space-y-4"
      onSubmit={(e) =>
        submit(e, async () => {
          await api.disableTOTP({ password, code: code.trim() });
          onDone({ totp_enabled: false }, 'Two-step sign-in is off');
        })
      }
    >
      <AccountName user={user} />
      <p className="text-base text-ink-secondary leading-normal">
        After this, your password alone is enough to sign in.
      </p>
      <PasswordField
        label="Your password"
        name="password"
        required
        autoFocus
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <TextField
        label="Code"
        type="text"
        name="code"
        required
        autoComplete="one-time-code"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        className="font-mono tracking-wider"
        hint="The 6 digits in your authenticator app, or one of your recovery codes."
      />
      <FormError>{error}</FormError>
      <SubmitButton busy={busy} busyLabel="Turning off…">
        Turn off
      </SubmitButton>
    </form>
  );
}

/** Set, change or remove the PIN. An existing one needs the PIN itself or, for the account's owner, the password. */
export function PinForm({ user, remove = false, onDone }: FormProps & { remove?: boolean }) {
  const [proof, setProof] = useState('');
  const [withPassword, setWithPassword] = useState(false);
  const [pin, setPin] = useState('');
  const { busy, error, submit, setError } = useSubmit(
    user.id,
    remove ? 'Couldn’t remove your PIN. Try again.' : 'Couldn’t save your PIN. Try again.',
    WRONG_OWN_PASSWORD,
  );
  const digits = (value: string) => value.replace(/\D/g, '').slice(0, 8);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) =>
        submit(e, async () => {
          const res = await api.setOwnPIN({
            pin: remove ? '' : pin,
            ...(user.has_pin ? (withPassword ? { current_password: proof } : { current_pin: proof }) : {}),
          });
          onDone({ has_pin: res.has_pin }, res.has_pin ? 'PIN saved' : 'PIN removed');
        })
      }
    >
      <p className="text-base text-ink-secondary leading-normal">
        {remove
          ? 'Anyone using this account will be able to switch to your profile.'
          : user.is_managed
            ? 'Lune asks for it when someone switches to this profile.'
            : 'Lune asks for it when someone switches to your profile from another one on this account.'}
      </p>
      {withPassword && <AccountName user={user} />}
      {user.has_pin && (
        <div>
          <PasswordField
            key={withPassword ? 'password' : 'pin'}
            label={withPassword ? 'Your password' : 'Current PIN'}
            noun={withPassword ? 'password' : 'PIN'}
            name={withPassword ? 'password' : 'current-pin'}
            required
            autoFocus
            inputMode={withPassword ? undefined : 'numeric'}
            autoComplete={withPassword ? 'current-password' : 'off'}
            value={proof}
            onChange={(e) => setProof(withPassword ? e.target.value : digits(e.target.value))}
          />
          {!user.is_managed && (
            <button
              type="button"
              onClick={() => {
                setWithPassword((v) => !v);
                setProof('');
                setError('');
              }}
              className={`${FORM_LINK} mt-1`}
            >
              {withPassword ? 'Use your PIN instead' : 'Forgot it? Use your password'}
            </button>
          )}
        </div>
      )}
      {!remove && (
        <PasswordField
          label={user.has_pin ? 'New PIN' : 'PIN'}
          noun="PIN"
          name="new-pin"
          required
          autoFocus={!user.has_pin}
          minLength={4}
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(digits(e.target.value))}
          hint="4 to 8 digits"
        />
      )}
      <FormError>{error}</FormError>
      <SubmitButton busy={busy} busyLabel={remove ? 'Removing…' : 'Saving…'}>
        {remove ? 'Remove PIN' : 'Save PIN'}
      </SubmitButton>
    </form>
  );
}
