const KNOWN_MESSAGES: Record<string, string> = {
  'invalid username or password': 'Incorrect username or password.',
  'invalid credentials': 'Incorrect username or password.',
  'collection not found': 'This collection couldn’t be found.',
  'library or media item not found': 'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  'media item not found': 'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  'item not found': 'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  'series not found': 'This series couldn’t be found.',
  'library not found': 'This library couldn’t be found.',
  'invite not found': 'This invitation link is invalid or has expired.',
  'invitation not found': 'This invitation link is invalid or has expired.',
  'invite expired': 'This invitation link has expired.',
  'invite already used': 'This invitation link has already been used.',
  'account is disabled': 'This account has been disabled.',
  'user is disabled': 'This account has been disabled.',
  'authentication required': 'Please sign in to continue.',
  'unauthorized': 'Please sign in to continue.',
  'access to this library is restricted': 'You don’t have access to this library.',
  'forbidden': 'You don’t have permission to view this.',
  'too many requests': 'Too many attempts. Please wait a moment and try again.',
  'that watch together room doesn\'t exist or has ended': 'That room has ended, or the code isn’t right.',
  'you aren\'t in this room': 'You’re no longer in this room.',
  'only the host can do that': 'Only the host can do that.',
  'the room changed; try again': 'The room just changed. Try again.',
  'this room is full': 'This room is full.',
  'the host has locked this room': 'The host has locked this room. Ask them to invite you.',
  'too many watch together rooms are active': 'Too many rooms are open on this server. Try again later.',
  'this title isn\'t available to your profile': 'Your profile can’t watch this title.',
  'invalid watch together request': 'That didn’t work. Try again.',
  'watch together error': 'Something went wrong. Try again.',
};

/**
 * Turns a raw server error message (often lowercase or developer-oriented, like
 * "invalid username or password" or "library or media item not found") into plain,
 * sentence-case copy suitable for the UI.
 */
export function formatServerError(err: unknown, fallback: string): string {
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : '';
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  const key = trimmed.toLowerCase().replace(/[.!]+$/, '');
  const mapped = KNOWN_MESSAGES[key];
  if (mapped) return mapped;

  if (key.includes('rate limit') || key.includes('too many')) {
    return 'Too many attempts. Please wait a moment and try again.';
  }

  return trimmed[0].toUpperCase() + trimmed.slice(1);
}
