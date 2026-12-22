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
  'title is already in your library': 'This is already in your library.',
  'title already has an active request': 'Someone has already asked for this title.',
  'request cannot be modified in its current state': 'This request has already been dealt with. Refresh to see where it is now.',
  'insufficient permissions': 'You don’t have permission to do this.',
  'request not found': 'This request is no longer there. It may have been deleted.',
  'media requests are disabled': 'Requests are turned off on this server.',
  'media request operation failed': 'Something went wrong. Try again in a moment.',
  'too many requests': 'Too many attempts. Please wait a moment and try again.',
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
