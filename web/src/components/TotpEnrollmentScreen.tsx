import { useState } from 'react';
import type { User } from '../lib/api';
import { AuthLayout } from './AuthLayout';
import { FORM_SECONDARY } from './FormField';
import { RECOVERY_INTRO, RECOVERY_TITLE, RecoveryCodes, TwoStepSetup } from './TwoStep';

interface Props {
  user: User;
  onCompleted: () => void;
  onSignOut: () => void;
}

/** Shown instead of Lune while an admin requires two-step sign-in and this person hasn't set it up. */
export function TotpEnrollmentScreen({ user, onCompleted, onSignOut }: Props) {
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  if (recoveryCodes) {
    return (
      <AuthLayout title={RECOVERY_TITLE} intro={RECOVERY_INTRO}>
        <RecoveryCodes codes={recoveryCodes} username={user.username} onDone={onCompleted} />
      </AuthLayout>
    );
  }
  return (
    <AuthLayout
      tall
      title="Set up two-step sign-in"
      intro="This server asks you for a second code when you sign in."
      actions={
        <button type="button" onClick={onSignOut} className={FORM_SECONDARY}>
          Sign out
        </button>
      }
    >
      <TwoStepSetup username={user.username} required onEnabled={setRecoveryCodes} onAlreadyOn={onCompleted} />
    </AuthLayout>
  );
}
