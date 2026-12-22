import assert from 'node:assert/strict';
import { test } from 'node:test';

import { actionErrorMessage, formatServerError, watchedErrorMessage } from '../src/lib/errorMessage.ts';

test('maps common raw server errors into plain sentence-case messages', () => {
  assert.equal(formatServerError(new Error('invalid username or password'), 'Fallback'), 'Incorrect username or password.');
  assert.equal(formatServerError(new Error('collection not found'), 'Fallback'), 'This collection couldn’t be found.');
  assert.equal(
    formatServerError(new Error('library or media item not found'), 'Fallback'),
    'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  );
  assert.equal(formatServerError(new Error('account is disabled'), 'Fallback'), 'This account has been disabled.');
});

test('capitalizes unknown lowercase messages and falls back when empty', () => {
  assert.equal(formatServerError(new Error('database temporarily busy'), 'Fallback'), 'Database temporarily busy');
  assert.equal(formatServerError(new Error(''), 'Fallback message.'), 'Fallback message.');
  assert.equal(formatServerError(null, 'Fallback message.'), 'Fallback message.');
});

test('a failed watched mark says what didn’t change, in plain words', () => {
  assert.equal(watchedErrorMessage('this', true), 'Couldn’t mark this as watched. Try again.');
  assert.equal(watchedErrorMessage('the season', false), 'Couldn’t mark the season as unwatched. Try again.');
});

/** Stands in for `ApiError`: an error carrying the server's status. */
const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

test('a failed action says what didn’t happen, then why', () => {
  const failed = 'Couldn’t add this to your watchlist.';
  const say = (err: unknown, online = true) => actionErrorMessage(failed, err, online).slice(failed.length + 1);

  assert.equal(say(apiError(401, 'authentication required')), 'You’re signed out. Reload the page to sign in again.');
  // Server faults aren't quoted.
  assert.equal(say(apiError(500, 'internal library error')), 'The server had a problem. Try again in a moment.');
  assert.equal(say(apiError(502, 'Request failed (502)')), 'The server had a problem. Try again in a moment.');
  assert.equal(say(new TypeError('Failed to fetch'), false), 'You’re offline. Check your connection and try again.');
  assert.equal(say(new TypeError('Load failed')), 'Can’t reach the server. Check your connection and try again.');
  // What the server refused, and why, still reaches the reader, as a sentence.
  assert.equal(say(apiError(409, 'library scan is already running')), 'Library scan is already running.');
  assert.equal(say(apiError(429, 'rate limit exceeded')), 'Too many attempts. Please wait a moment and try again.');
  assert.equal(say(undefined), 'Try again.');
  // An answer from the server means it was reached, whatever the browser thinks.
  assert.equal(say(apiError(403, 'access to this library is restricted'), false), 'You don’t have access to this library.');
});

test('a failed watched mark gives the reason too', () => {
  assert.equal(
    watchedErrorMessage('this', true, apiError(401, 'authentication required')),
    'Couldn’t mark this as watched. You’re signed out. Reload the page to sign in again.',
  );
});
