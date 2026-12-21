import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatServerError } from '../src/lib/errorMessage.ts';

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
