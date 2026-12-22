import assert from 'node:assert/strict';
import { test } from 'node:test';

import { actionErrorMessage, crowdsecProblem, formatServerError, technicalDetails, watchedErrorMessage } from '../src/lib/errorMessage.ts';

test('maps common raw server errors into plain sentence-case messages', () => {
  assert.equal(formatServerError(new Error('invalid username or password'), 'Fallback'), 
    'That username and password don’t match. Check both and try again.',
  );
  assert.equal(formatServerError(new Error('collection not found'), 'Fallback'), 'This collection couldn’t be found.');
  assert.equal(
    formatServerError(new Error('library or media item not found'), 'Fallback'),
    'This title couldn’t be found. It may have been removed or you may no longer have access to it.',
  );
  assert.equal(formatServerError(new Error('account is disabled'), 'Fallback'), 
    'This account has been turned off. Ask the person who runs this server.',
  );
});

test('capitalizes unknown lowercase messages and falls back when empty', () => {
  assert.equal(formatServerError(new Error('database temporarily busy'), 'Fallback'), 'Database temporarily busy');
  assert.equal(formatServerError(new Error(''), 'Fallback message.'), 'Fallback message.');
  assert.equal(formatServerError(null, 'Fallback message.'), 'Fallback message.');
});

test('explains why a request was refused in plain words', () => {
  const say = (raw: string) => formatServerError(new Error(raw), 'Fallback');
  assert.equal(say('title is already in your library'), 'This is already in your library.');
  assert.equal(say('title already has an active request'), 'Someone has already asked for this title.');
  assert.equal(say('media requests are disabled'), 'Requests are turned off on this server.');
  assert.equal(say('media request operation failed'), 'Something went wrong. Try again in a moment.');
});

test('drops the category the server puts in front of a message', () => {
  assert.equal(
    formatServerError(new Error('conflict: username already exists'), 'Fallback'),
    'That username is taken. Choose another one.',
  );
  assert.equal(
    formatServerError(new Error('validation error: username must not contain spaces or control characters'), 'Fallback'),
    'Your username can’t have spaces in it.',
  );
});

test('explains form checks without field paths', () => {
  const say = (details: string) => formatServerError(new Error(`validation failed (${details})`), 'Fallback');
  assert.equal(say('body.username: expected length >= 2'), 'Your username needs 2 to 64 characters.');
  assert.equal(say('body.new_password: expected length >= 8'), 'Your new password needs at least 8 characters.');
  assert.equal(say('body.password: expected length <= 128'), 'Your password can have up to 128 characters.');
  assert.equal(say('body.current_password: expected length >= 1'), 'Your current password can’t be empty.');
  assert.equal(
    say('body.username: expected length >= 2; body.password: expected length >= 8'),
    'Your username needs 2 to 64 characters.',
  );
  assert.equal(say('body.paths[0]: expected string'), 'Something you typed isn’t right. Check it and try again.');
});

test('says how long a lockout lasts, rounded up', () => {
  const say = (wait: string) => formatServerError(new Error(`too many failed attempts; retry in ${wait}`), 'Fallback');
  assert.equal(say('45s'), 'Too many attempts. Wait a minute and try again.');
  assert.equal(say('14m32s'), 'Too many attempts. Wait 15 minutes and try again.');
  assert.equal(say('2h0m0s'), 'Too many attempts. Wait 2 hours and try again.');
  assert.equal(formatServerError(new Error('too many requests'), 'Fallback'), 'Too many attempts. Wait a few minutes and try again.');
});

test('a caller can replace a translation that means something else there', () => {
  const overrides = { 'invalid username or password': 'That isn’t your current password.' };
  assert.equal(
    formatServerError(new Error('invalid username or password'), 'Fallback', overrides),
    'That isn’t your current password.',
  );
  assert.equal(
    formatServerError(new Error('Watch Together is turned off on this server'), 'Fallback', overrides),
    'Watch Together is turned off on this server.',
  );
});

test('hides status codes and browser wording', () => {
  assert.equal(formatServerError(new Error('Request failed (502)'), 'Couldn’t save that.'), 'Couldn’t save that.');
  assert.equal(
    formatServerError(new TypeError('Failed to fetch'), 'Fallback'),
    'Lune can’t reach the server. Check your connection and try again.',
  );
  assert.equal(
    formatServerError(new Error('remote server authentication failed: plex rejected token (HTTP 401)'), 'Fallback'),
    'Plex didn’t accept that sign-in. Check it and try again.',
  );
  assert.equal(
    formatServerError(new Error('remote server request failed: jellyfin request failed: dial tcp 10.0.0.9: i/o timeout'), 'Fallback'),
    'Lune couldn’t get an answer from Jellyfin. Check the address, and that the server is on.',
  );
});

test('names the folder the server couldn’t use', () => {
  assert.equal(
    formatServerError(new Error('invalid library root path: directory does not exist: /media/Filmz'), 'Fallback'),
    'There’s no folder at /media/Filmz on the server. Check the path and try again.',
  );
  assert.equal(
    formatServerError(new Error('invalid library root path: directory is not readable: /media/films'), 'Fallback'),
    'Lune isn’t allowed to open /media/films. Change who can read that folder, then try again.',
  );
});

test('messages from importing name the problem, not the field', () => {
  assert.equal(
    formatServerError('servers[0].url: must start with http:// or https://', 'x'),
    'The address needs to start with http:// or https://.',
  );
  assert.match(formatServerError('validation failed (body.data.items[0].title: expected required property)', 'x'), /that file/);
  assert.equal(formatServerError('internal library error (tmdb /search/movie returned status 500)', 'Couldn’t search.'), 'Couldn’t search.');
  assert.equal(formatServerError('at most 20 servers', 'x'), 'You can add up to 20 servers.');
  assert.match(
    formatServerError(
      'invalid import request: remote_user_id is required when authenticating with an API key on a multi-user jellyfin server',
      'x',
    ),
    /choose whose account/,
  );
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

  assert.equal(say(apiError(401, 'authentication required')), 'You’ve been signed out. Reload the page to sign in again.');
  // Server faults aren't quoted.
  assert.equal(say(apiError(500, 'internal library error')), 'Something went wrong on the server. Try again.');
  assert.equal(say(apiError(502, 'Request failed (502)')), 'Something went wrong on the server. Try again.');
  assert.equal(say(new TypeError('Failed to fetch'), false), 'You’re offline. Check your connection and try again.');
  assert.equal(say(new TypeError('Load failed')), 'Lune can’t reach the server. Check your connection and try again.');
  // What the server refused, and why, still reaches the reader, as a sentence.
  assert.equal(say(apiError(409, 'library scan is already running')), 'Library scan is already running.');
  assert.equal(say(apiError(429, 'rate limit exceeded')), 'Too many attempts. Wait a few minutes and try again.');
  assert.equal(say(undefined), 'Try again.');
  // An answer from the server means it was reached, whatever the browser thinks.
  assert.equal(say(apiError(403, 'access to this library is restricted'), false), 'You don’t have access to this library.');
});

test('a failed watched mark gives the reason too', () => {
  assert.equal(
    watchedErrorMessage('this', true, apiError(401, 'authentication required')),
    'Couldn’t mark this as watched. You’ve been signed out. Reload the page to sign in again.',
  );
});

test('a fault keeps its exact error for the details, and one without words gets the page’s own sentence', () => {
  const fault = (message: string, status = 502) => Object.assign(new Error(message), { status });
  assert.equal(formatServerError(fault('Request failed (502)'), 'Couldn’t load this.'), 'Couldn’t load this.');
  assert.equal(technicalDetails(fault('Request failed (502)')), '');
  const images = fault('image provider request failed (Get "[hidden]": EOF)');
  assert.equal(formatServerError(images, 'Fallback'), 'Couldn’t get images from TMDB. Try again in a moment.');
  assert.equal(technicalDetails(images), 'Get "[hidden]": EOF');
  assert.equal(technicalDetails(fault('not found (x)', 404)), '');
});

test('CrowdSec problems are said in plain words', () => {
  for (const [raw, want] of [
    ['could not reach CrowdSec LAPI: Head "[hidden]": dial tcp: connect: connection refused', /^Couldn’t reach CrowdSec/],
    ['connection failed: Get "[hidden]": EOF', /^Couldn’t reach CrowdSec/],
    ['authentication rejected by CrowdSec LAPI (HTTP 403)', /didn’t accept the API key/],
    ['authentication failed: invalid CrowdSec bouncer API key (HTTP 403)', /didn’t accept the API key/],
    ['CrowdSec bouncer API key is required', /^Enter the CrowdSec API key/],
    ['crowdsec_url must include a host', /address isn’t right/],
    ['CrowdSec LAPI returned HTTP 500', /didn’t answer as expected/],
  ] as const) assert.match(crowdsecProblem(raw), want);
});
