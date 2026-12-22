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
  // What browsers say when a request never gets an answer (Chrome, Safari, Firefox).
  'failed to fetch': 'Can’t reach the server. Check your connection and try again.',
  'load failed': 'Can’t reach the server. Check your connection and try again.',
  'networkerror when attempting to fetch resource': 'Can’t reach the server. Check your connection and try again.',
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

/**
 * What a title page says when an action fails: what didn't happen, then why. Being offline or signed
 * out is said as such; a fault on the server's side is not quoted at the reader.
 */
export function actionErrorMessage(
  failed: string,
  err: unknown,
  online = typeof navigator === 'undefined' || navigator.onLine !== false,
): string {
  const status = err instanceof Error && 'status' in err ? Number(err.status) : 0;
  let why: string;
  if (status === 401) why = 'You’re signed out. Reload the page to sign in again.';
  else if (status >= 500) why = 'The server had a problem. Try again in a moment.';
  else if (!status && !online) why = 'You’re offline. Check your connection and try again.';
  else why = formatServerError(err, 'Try again.');
  return `${failed} ${/[.!?]$/.test(why) ? why : `${why}.`}`;
}

export function watchedErrorMessage(
  what: 'this' | 'the season' | 'the series',
  watched: boolean,
  err?: unknown,
): string {
  return actionErrorMessage(`Couldn’t mark ${what} as ${watched ? 'watched' : 'unwatched'}.`, err);
}
