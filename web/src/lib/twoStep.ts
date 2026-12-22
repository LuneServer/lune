/** Helpers for setting up two-step sign-in. Pure, so they can be tested without a page. */

/** The key in groups of four, which is how authenticator apps show it and people read it out. */
export function groupKey(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

/** What was typed or pasted into the code box, as the six digits the server wants. */
export function codeDigits(text: string): string {
  return text.replace(/\D/g, '').slice(0, 6);
}

/** The text file someone keeps their recovery codes in. */
export function recoveryCodesFile(codes: readonly string[], account: string, server: string): string {
  return [
    'Lune recovery codes',
    `Server: ${server}`,
    `Username: ${account}`,
    '',
    'If you lose your phone, use one of these instead of the 6-digit code when you sign in.',
    'Each one works once. Keep this file somewhere safe, and not on the phone itself.',
    '',
    ...codes,
    '',
  ].join('\n');
}

/** For someone whose recovery codes were made but never reached them: how to get new ones. */
export function missedCodesAdvice(required: boolean): string {
  return required
    ? 'If you didn’t save them somewhere else, ask an admin to reset your two-step sign-in. Then set it up again, and Lune gives you new codes.'
    : 'If you didn’t save them somewhere else, turn two-step sign-in off in Settings and then on again. Lune gives you new codes each time.';
}
